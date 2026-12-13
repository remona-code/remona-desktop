// reMona — ajanlar arası koordinasyon: aynı projede çalışan ajanların
// birbirine "ben bu dosyayı değiştiriyorum" diyebilmesi.
//
// SORUN: aynı çalışma alanında aynı anda birden fazla ajan koşar — paralel alt
// ajanlar, yan yana açık sohbetler, hatta ikinci bir uygulama penceresi. Hepsi
// aynı dosyalara yazar ve hiçbiri diğerinin ne yaptığını görmez. Sonuç iki
// klasik bozulmadır: (1) kaybolan güncelleme — A'nın bağlamı okuduğu hâliyle
// yazdığı dosyada B'nin değişikliği silinir; (2) çakışan tasarım — iki ajan
// aynı fonksiyonu iki farklı biçimde yazar.
//
// ÇÖZÜM: talepli (claimed) bir DEFTER. Bir ajan değiştireceği yolu TALEP eder,
// bitince bırakır; yazma araçları (write_file/edit_file/patch) ve yol adı geçen
// kabuk komutları bu deftere karşı DENETLENİR: başka CANLI bir ajanın tuttuğu
// yola yazmak reddedilir ve model ne yapacağını söyleyen net bir hata alır.
// Talebi alan ajan da mesajı görür (kendi turunun başında sistem notu olarak).
//
// NEDEN DOSYA TABANLI VE KİLİTSİZ: defter üç ayrı kapsam arasında paylaşılmalı
// — aynı süreçteki alt ajanlar, aynı süreçteki diğer sohbetler ve AYRI uygulama
// pencereleri (başka süreç). Tek bir paylaşılan JSON dosyası oku-değiştir-yaz
// gerektirir; iki süreç aynı anda yazarsa biri kaybolur. Bunun yerine HER AJAN
// YALNIZ KENDİ DOSYASINI yazar:
//
//   <çalışma alanı>/.remona/collab/agents/<ajan-id>.json    ← sahibi yazar
//   <çalışma alanı>/.remona/collab/inbox/<ajan-id>/<ms>.json ← gönderen yazar
//                                                          (alan taraf okur+siler)
//
// Okuyan taraf dizini tarar ve canlı kayıtları birleştirir. Yazma yarışı yok,
// kilit dosyası yok (Windows'ta mkdir kilidi kırılgandır), yarım yazım yok:
// önce geçici dosya yazılır, sonra rename edilir (rename atomiktir).
//
// CANLILIK: her kayıt kalp atışı taşır (`at`). Aynı süreçte koşan ajanlar
// bellekteki kayıttan KESİN bilinir; başka sürecin ajanı için kalp atışı yaşına
// bakılır. Ölmüş/bitmiş bir ajanın talebi kimseyi KİLİTLEMEZ: yazma yalnız
// CANLI tutucuya karşı engellenir, bitmiş tutucu uyarı olarak bildirilir ve
// talep devralınır (kullanıcı bir pencereyi kapatıp diğerinde devam edebilmeli).
// Her talebin ayrıca kendi son kullanma anı vardır (`until`); dolan talep
// kimseyi engellemez, defterde "süresi geçti" olarak görünür.
//
// ANLAŞMA (müzakere): engel tek başına yeterli değildir. "Yazamadım" diyen
// ajanın elinde yalnız iki kötü seçenek kalırdı: işi bırakmak ya da boşuna
// beklemek. Bu yüzden engelin yanında bir MÜZAKERE protokolü var:
//
//     propose  →  respond(accept | decline | counter)   ·   retract (kendi önerini geri çek)
//
// Kritik ayrım: yanıt bir TAAHHÜT değil EYLEMDİR. `accept` diyen ajan o anda
// kendi talebini BIRAKIR (yazma sonrası koruma dahil: kayıtla birlikte `note`
// de gider), böylece isteyen taraf dosyayı yeniden okuduktan sonra hemen
// yazabilir. Söz verip bırakmamak, engellemenin çözmeyi vaad ettiği kaybolan
// güncellemeyi geri getirirdi. `counter` da öyledir: elde tutulan yolun kabul
// edilen kısmını hemen verir.
//
// Öneri, VERENİN kaydında durur ve orada yanıtlanır: her ajan yalnız kendi
// dosyasını yazdığı için kimse başkasının kaydına "yanıtlandı" yazamaz. Bu
// yüzden verilen yanıt, yanıtlayanın kendi kaydındaki `answers` defterine
// düşer ve isteyen tarafa MESAJLA gider (kendi önerisinin durumu ancak mesajı
// alınca değişir). Uzlaşma iki kaydın birleşiminde görünür.
//
// KARŞILIKLI BEKLEME: A, B'den bir yol istiyor ve B de A'dan bir yol istiyorsa
// ortada bir TAKAS vardır — ikisi de kabul ederse ikisi de kazanır. Üç ve daha
// fazla ajanla HALKA oluşursa (A→B→C→A) "ikisi de kabul etsin" yetmez; kural
// deterministiktir: halkada yolu EN UZUN SÜREDİR tutan kalır, diğerleri
// çekilir. Kural defterde YAZILIDIR çünkü ajanlar tur tur çalışır: kilitlenmeyi
// ancak iki tarafın da okuyabildiği ortak bir kural çözer.
//
// ANLAŞMANIN DÜRÜSTLÜĞÜ: müzakere yalnız "kabul" ve "ret" değildir; üç sessiz
// yalanı kapatmak zorundadır. (1) Kurulan öneri geri ÇEKİLEBİLMELİDİR, yoksa
// kimsenin istemediği bir teklif karşı tarafı dakikalarca meşgul eder.
// (2) "Kabul ettim" ile "bıraktım" ayrı şeylerdir: kabul eden taraf yolu artık
// tutmuyorsa mesaj bunu SÖYLER, "yol boş" demez. (3) Süresi geçen öneri
// silinmez, 'expired' olarak iz bırakır — cevapsızlık da bir sonuçtur ve
// görünmezse ajan aynı yolu sonsuz kez ister.
//
// KAPSAM DIŞI: bu katman bir dosya SÜRÜMLEME aracı değildir (git'in işi) ve
// kullanıcıya karşı bir yetki kapısı değildir (bkz. providers/permission.js).
// Tek işi ajanların birbirini ezmesini önlemek, anlaşmalarını mümkün kılmak ve
// kimin ne yaptığını görünür kılmaktır.
'use strict';

const fs = require('fs');
const path = require('path');
const appdir = require('./appdir');

// ── sabitler ────────────────────────────────────────────────────────────────

const DIR = [appdir.APP_DIR, 'collab'];
// Süreç kimliği: kaydın hangi uygulama penceresinden geldiğini ayırır. Aynı
// süreçteki koşular bellekteki `runs` ile kesin bilinir; bu damga yalnız
// süreçler arası ayrım için taşınır.
const INSTANCE = 'p' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
// Süreç içindeki servis örneği sayacı: tek süreçte birden fazla örnek
// kurulabilir (denetimler, gömülü kullanım). Her örnek KENDİ damgasını taşır
// ki "bu örneğin bitmiş koşusu" ile "başka örneğin canlı koşusu" ayırt
// edilebilsin — ikisi de aynı süreçte ve aynı pid'dedir.
let INSTANCE_SEQ = 0;

const ALIVE_MS = 60 * 1000;          // kalp atışı penceresi (süreçler arası canlılık)
const CLAIM_TTL_MS = 10 * 60 * 1000; // elle alınan talebin ömrü
// Bir ajanın SON YAZDIĞI yol ne kadar korunur. Tur bitince dosyanın durumu
// korunur: aynı dosyada başka bir ajanı YENİDEN yazmaya bırakmak, yarım kalmış
// düzenlemeyi ezer. Ajan bu yolu kendi sonraki turunda yeniden yazabilir —
// koruma kendi sahibini engellemez, yalnız başkasını durdurur.
const POST_WRITE_HOLD_MS = 5 * 60 * 1000;
const WRITE_TTL_MS = 3 * 60 * 1000;  // yazmadan doğan talebin ömrü
const PRUNE_MS = 20 * 60 * 1000;     // ölü kayıt/dosya temizliği
const TOUCH_MS = 4000;               // kalp atışı yazma sıklığı (diske yazma tavanı)
const ANNOUNCE_GAP_MS = 20 * 1000;   // aynı yollar için duyuru seyreltme
const READ_MAX = 40;                 // dizinden okunacak azami kayıt
const MSG_MAX = 30;                  // tur başına teslim edilecek azami mesaj
const MSG_TEXT_MAX = 700;
const MAX_AGENTS = 16;
const PATH_MAX = 200;
// Önerinin ömrü: karşı taraf bu süre içinde yanıtlamazsa öneri düşer. Süre
// ŞART: yanıtlanmamış bir öneri "bekliyorum" demek olurdu ve ajan onu sonsuza
// dek beklenti olarak taşırdı (tur tur çalışan bir ajanın beklemesi kilitlenme
// demektir).
const PROP_TTL_MS = 8 * 60 * 1000;
const PROP_MAX = 12;                 // ajanda tutulacak azami öneri
const ANSWER_MAX = 24;               // ajanda tutulacak azami verilmiş yanıt
// İstenebilecek şeyler: release = yolu bırak (yazacağım), share = yalnız
// okuyacağım (yol BIRAKILMAZ), handoff = işi devralıyorum (bırak + yeniden oku).
const ASKS = ['release', 'share', 'handoff'];
const VERDICTS = ['accept', 'decline', 'counter'];
// Öneri/yanıt mesajlarının türleri. Bunlar `send` ile elle yazılan notlardan
// ayrıdır: taşıdıkları `id`/`re` alanı olmadan müzakere yürümez.
const PROP_KINDS = ['propose', 'accept', 'decline', 'counter', 'retract'];

// ── küçük yardımcılar ───────────────────────────────────────────────────────

const nowMs = () => Date.now();

// norm — karşılaştırma biçimi: göreli, POSIX ayırıcı, sonunda / yok.
function norm(p) {
  let s = String(p == null ? '' : p).trim().replace(/\\/g, '/');
  while (s.startsWith('./')) s = s.slice(2);
  while (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  return s.slice(0, PATH_MAX);
}

// overlaps — iki talep çakışıyor mu? Tam eşleşme, dizin kapsama
// (`renderer` ⊇ `renderer/app.js`) ve `*` (tüm çalışma alanı) çakışır sayılır.
function overlaps(a, b) {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  if (x === '*' || y === '*') return true;
  return x.startsWith(y + '/') || y.startsWith(x + '/');
}

// ── komut yazma niyeti ──────────────────────────────────────────────────────
//
// Kabuk kapısı KABA olmak zorundadır: kabuğun ne yazacağını kesin bilemeyiz,
// elimizdeki tek ipucu komut metnidir. Ama fazla kaba olmak da yanlış: bir
// ajanın dosyayı yalnız OKUYAN komutu (`node --check x.js`, `type x.js`,
// `Get-Item x.js`) engellenirse ajan kör kalır — inceleyemediği dosyayı
// doğru yazamaz ve kilit "koordinasyon" değil "felç" olur. Kural: YAZMA niyeti
// gösteren komut engellenir, salt-okunur inceleme serbesttir.

// Yazma/silme fiilleri (cmd + PowerShell + yaygın kabuk araçları).
const WRITE_VERB_RE = /(^|[\s&|;(])(del|erase|rm|rmdir|rd|ren|rename|move|mv|copy|cp|tee|truncate|touch|mkdir|set-content|add-content|out-file|remove-item|new-item|clear-content|sed\s+-i|dd)\b/i;
// git'in çalışma ağacını YENİDEN YAZAN alt komutları: başka bir ajanın
// çalışmasını geri almak da bir yazmadır (git status/diff/log salt-okunurdur).
const GIT_WRITE_RE = /\bgit\s+(checkout|restore|reset|clean|apply|stash|switch|rm|mv|merge|rebase|cherry-pick|revert)\b/i;
// Program çalıştırmak yan etki üretebilir: dosyayı argüman alan bir yorumlayıcı
// "yazabilir" sayılır (aşağıdaki salt-sözdizimi istisnası dışında).
const EXEC_RE = /\b(node|npm|npx|pnpm|yarn|python[0-9.]*|py|ruby|perl|php|deno|bun|tsx|ts-node|electron|make|cmake|gradle|mvn|dotnet|cargo|go|javac|java|gcc|g\+\+|cl|tsc|esbuild|vite|webpack|rollup|jest|vitest|mocha)\b/i;
// Salt sözdizimi kontrolü: programı ÇALIŞTIRMAZ ve diske yazmaz.
const SYNTAX_CHECK_RE = /\b(node\s+(--check|-c)|tsc\s+--noEmit|python[0-9.]*\s+-m\s+py_compile|py\s+-m\s+py_compile)\b/i;

// onlySyntaxCheck — komutun TAMAMI salt sözdizimi kontrolü mü? Zincirin her
// parçası sözdizimi kontrolü (ya da sessiz echo) olmalı: `node --check a.js &&
// rm a.js` gibi gizli yazma, zincirdeki `rm` ile zaten yakalanır.
function onlySyntaxCheck(text) {
  const parts = String(text || '').split(/&&|\|\||;|\n/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return false;
  return parts.every((p) => SYNTAX_CHECK_RE.test(p) || /^(echo|printf|rem)\b/i.test(p));
}

// commandWrites — komut metni diske yazma niyeti taşıyor mu? Yönlendirme (`>`,
// `>>`) her zaman yazma sayılır; yazma fiili ya da (salt-sözdizimi kontrolü
// olmayan) program çalıştırma da öyle. Aksi hâlde komut salt-okunur kabul
// edilir ve dosya kapısı onu HİÇ engellemez.
function commandWrites(text) {
  const t = String(text || '');
  if (!t.trim()) return false;
  if (/>>?/.test(t)) return true;
  if (WRITE_VERB_RE.test(t)) return true;
  if (GIT_WRITE_RE.test(t)) return true;
  if (EXEC_RE.test(t) && !onlySyntaxCheck(t)) return true;
  return false;
}

// safeId — ajan kimliğini dosya adı olarak güvenli hâle getirir (sohbet
// kimlikleri kullanıcı verisinden gelebilir; ayırıcı karakterler kaçırılır).
function safeId(raw) {
  const s = String(raw == null ? '' : raw).trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return (s || 'ajan').slice(0, 48);
}

function collabRoot(ws) {
  appdir.adoptWorkspace(ws);
  return path.join(String(ws || ''), ...DIR);
}
function agentsDir(ws) { return path.join(collabRoot(ws), 'agents'); }
function agentFile(ws, id) { return path.join(agentsDir(ws), safeId(id) + '.json'); }
function inboxDir(ws, id) { return path.join(collabRoot(ws), 'inbox', safeId(id)); }
function runKey(ws, id) { return path.resolve(String(ws || '')) + '|' + safeId(id); }

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

// writeJsonAtomic — önce geçici dosya, sonra rename. Yarı yazılmış bir kaydı
// okuyan taraf "bozuk kayıt" görüp ajanı ölü sanmasın diye şart.
function writeJsonAtomic(file, obj) {
  const tmp = file + '.' + process.pid + '.' + Math.random().toString(36).slice(2, 6) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8');
  fs.renameSync(tmp, file);
}

function tryUnlink(file) {
  try { fs.unlinkSync(file); } catch { /* yarış: başkası sildi */ }
}

// relTime — defter ve hata metinleri için okunur yaş ("2 dk önce").
function relTime(at, now) {
  const d = Math.max(0, (now || nowMs()) - (Number(at) || 0));
  if (d < 5000) return 'şimdi';
  if (d < 60000) return Math.round(d / 1000) + ' sn önce';
  if (d < 3600000) return Math.round(d / 60000) + ' dk önce';
  return Math.round(d / 3600000) + ' sa önce';
}

// ── defter okuma ────────────────────────────────────────────────────────────

// readRecords — dizindeki ajan kayıtları. Bozuk VE bayat dosyalar burada
// temizlenir (okuma yolu aynı zamanda çöp toplayıcıdır: ölü pencere kalıntısı
// defterde birikmesin).
function readRecords(ws, now = nowMs(), self = INSTANCE) {
  const dir = agentsDir(ws);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of names.slice(0, READ_MAX)) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(dir, name);
    let st = null;
    try { st = fs.statSync(file); } catch { continue; }
    if (!st.isFile()) continue;
    const rec = readJson(file);
    if (!rec || typeof rec !== 'object' || !rec.id) {
      if (now - st.mtimeMs > PRUNE_MS) tryUnlink(file);
      continue;
    }
    if (rec.instance !== self && now - st.mtimeMs > PRUNE_MS) {
      // Süresi çoktan geçmiş yabancı kayıt (ölü pencere kalıntısı): kimse
      // görmediği bir dosyayı defterde bırakmak yanlış "kim çalışıyor"
      // tablosu üretirdi.
      tryUnlink(file);
      continue;
    }
    out.push({ rec, file, mtimeMs: st.mtimeMs });
  }
  return out;
}

function claimRows(rec, now) {
  const list = Array.isArray(rec.claims) ? rec.claims : [];
  return list.map((c) => ({
    path: norm(c && c.path),
    kind: String((c && c.kind) || 'edit'),
    intent: String((c && c.intent) || ''),
    at: Number((c && c.at) || 0),
    until: Number((c && c.until) || 0),
    note: Number((c && c.note) || 0),
    expired: Number((c && c.until) || 0) <= now,
  })).filter((c) => c.path);
}

// askText — "ne istiyorum" satırı (defter + araç çıktısı aynı sözcükleri kullansın).
function askText(ask) {
  return ask === 'share' ? 'yalnız okumak istiyorum' : ask === 'handoff' ? 'işi devralmak istiyorum' : 'yolu bırakmanı istiyorum';
}

// propRows — bir kaydın önerilerini defter satırına çevirir. `meId` YALNIZ yön
// bilgisini belirler (dir): öneri çalışma alanındaki herkesin görebildiği açık
// bir kayıttır — gizli pazarlık, kimin neyi beklediğini belirsiz bırakırdı.
//
// "Yanıtlandı" bilgisi GÖRENİN defterinden gelir (`myAnswers`), öneri sahibinin
// defterinden değil: yanıtı veren taraf kendi kaydına yazar, öneri sahibinin
// kaydı ise ancak mesajı okuyunca güncellenir. İkisi karıştırılırsa yanıtlanmış
// bir öneri, yanıtlayanın ekranında sonsuza dek "bekliyor" görünür ve aynı yolu
// iki kez yanıtlamaya davet ederdi.
function propRows(rec, meId, now, myAnswers) {
  const list = Array.isArray(rec.props) ? rec.props : [];
  const mine = String(rec.id) === String(meId);
  const answers = Array.isArray(myAnswers) ? myAnswers : [];
  const rows = [];
  for (const p of list) {
    if (!p || !p.id) continue;
    const ans = mine ? null : answers.find((x) => x && x.id === p.id);
    const until = Number(p.until) || 0;
    rows.push({
      id: String(p.id),
      from: String(rec.id),
      to: String(p.to || ''),
      dir: (!mine && String(p.to) === String(meId) && meId) ? 'in' : 'out',
      ask: ASKS.includes(String(p.ask)) ? String(p.ask) : 'release',
      paths: (Array.isArray(p.paths) ? p.paths : []).map(norm).filter(Boolean),
      intent: String(p.intent || ''),
      at: Number(p.at) || 0,
      until,
      state: ans ? 'answered' : (String(p.state || '') || 'pending'),
      verdict: ans ? String(ans.verdict || '') : '',
      granted: (Array.isArray(p.granted) ? p.granted : []).map(norm).filter(Boolean),
      expired: until > 0 && until <= now,
    });
  }
  return rows;
}

// markRelations — bekleyen önerilerin arasındaki İKİ İLİŞKİYİ işaretler:
//
//   · TAKAS: A, B'den bir yol istiyor; B de A'dan bir yol istiyor. İkisi de
//     kabul ederse ikisi de kazanır (her kabul kendi yolunu bırakır). İkisi de
//     beklemeye devam ederse sadece tur kaybederler.
//   · HALKA: A→B→C→A gibi üç ve daha uzun bir döngü. Burada "ikiniz de kabul
//     edin" demek yetmez (herkes vermeden almak istiyor). Kural deterministik:
//     halkada yolu EN UZUN SÜREDİR tutan KALIR, diğerleri çekilir. Ajanlar tur
//     tur çalıştığı için bu kural iki tarafta da aynı sonucu vermeli — bu
//     yüzden kural kayda yazılır, ajanın sezgisine bırakılmaz.
//
// Kenar = bekleyen öneri (A → B). Halka araması MAX_AGENTS × PROP_MAX kenarda
// derinliği 4'e kadar sınırlıdır: defter küçüktür ve yanlış bir halka göstermek
// (yanlış "çekil" talimatı) hiç göstermemekten kötüdür.
function markRelations(agents) {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const live = (p) => p.state === 'pending' && !p.expired;

  // TAKAS (ikili)
  for (const a of agents) {
    for (const p of a.props) {
      if (!live(p)) continue;
      const b = byId.get(p.to);
      if (!b) continue;
      const q = b.props.find((x) => live(x) && x.to === a.id);
      if (!q) continue;
      p.trade = true;
      p.tradeWith = { id: q.id, by: b.id, title: b.title, paths: q.paths.slice(0, 6), ask: q.ask };
    }
  }

  // HALKA: bekleyen öneri grafiğinde basit döngüler (3–4 ajan). İki ajanlı
  // karşılıklı durum TAKAS'tır (yukarıda) — halka yalnız kimsenin tek başına
  // çözemediği üç ve daha fazla ajanlı döngüyü anlatır.
  const edges = [];
  for (const a of agents) for (const p of a.props) if (live(p) && byId.has(p.to)) edges.push({ from: a.id, to: p.to, prop: p });
  const adj = new Map();
  for (const e of edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from).push(e);
  }
  const found = [];
  for (const start of byId.keys()) {
    const stack = [];
    const dfs = (cur, depth, seen) => {
      if (depth > 4 || found.length > 8) return;
      for (const e of (adj.get(cur) || [])) {
        if (e.to === start) { if (seen.length >= 3) found.push({ edges: stack.concat([e]), ids: seen.slice(0, 4) }); continue; }
        if (seen.includes(e.to)) continue;
        stack.push(e);
        dfs(e.to, depth + 1, seen.concat([e.to]));
        stack.pop();
      }
    };
    dfs(start, 1, [start]);
  }
  for (const c of found) for (const e of c.edges) e.prop.ring = c.ids;
}

// ── fabrika ─────────────────────────────────────────────────────────────────

// createCollab — ana süreçte BİR kez kurulur (bkz. main.js). Tüm koşular
// (sohbetler + alt ajanlar) aynı örneği paylaşır: aynı süreçteki koordinasyon
// bellekte kesindir, defter yalnız süreçler arası görünürlük içindir.
function createCollab({ log = () => {} } = {}) {
  const runs = new Map();   // runKey → { rec, ws, id }
  // Bu servis örneğinin damgası: kayıtların sahibini süreç içinde de ayırır.
  const SELF = INSTANCE + '#' + (++INSTANCE_SEQ);

  function otherLive(ws, meId, now, board) {
    return board.agents.filter((a) => a.id !== meId && a.live);
  }

  // buildBoard — canlı + boşta ajanların ve taleplerinin tek görünümü
  // (araç çıktısı, UI paneli ve yazma kapısı aynı kaynaktan beslenir).
  //
  // CANLILIK KURALI (tek yerden): bir ajan ancak
  //   · BU süreçte şu an koşuyorsa (bellekteki tutamaç: kesin), ya da
  //   · kaydı BAŞKA bir servis örneğine aitse VE kalp atışı taze VE durumu
  //     "çalışıyor" ise
  // canlıdır. Bitmiş ("idle") bir koşu hiçbir durumda canlı sayılmaz: kilidi
  // sürdürmek, işi bitmiş bir ajanın arkasında kuyruk oluştururdu.
  function buildBoard(ws, meId) {
    const now = nowMs();
    const byId = new Map();
    for (const r of readRecords(ws, now, SELF)) byId.set(r.rec.id, { rec: r.rec, mtimeMs: r.mtimeMs });
    // Bu süreçte koşanlar bellekte kesindir: diskteki kalp atışı geride kalsa
    // bile canlı sayılır (yazma engeli yanlışlıkla açılmasın).
    for (const [k, r] of runs) {
      if (k !== runKey(ws, r.id)) continue;
      byId.set(r.id, { rec: r.rec, mtimeMs: r.rec.at || now });
    }
    const agents = [];
    // Görerin kendi verdiği yanıtlar: bir öneri "yanıtlandı" görünüyorsa bunu
    // bilen taraf yanıtlayandır (bkz. propRows).
    const meRow = meId ? byId.get(meId) : null;
    const myAnswers = meRow && Array.isArray(meRow.rec.answers) ? meRow.rec.answers : [];
    for (const [id, row] of byId) {
      const rec = row.rec;
      const entry = runs.get(runKey(ws, id));
      const myRun = !!(entry && entry.running === true);
      const myService = String(rec.instance || '') === SELF;
      const fresh = now - (Number(rec.at) || row.mtimeMs) <= ALIVE_MS;
      const working = rec.status !== 'idle';
      const live = myRun || (!myService && working && fresh);
      agents.push({
        id,
        title: String(rec.title || 'Ajan').slice(0, 70),
        kind: rec.kind === 'subagent' ? 'subagent' : 'chat',
        parent: String(rec.parent || ''),
        mode: String(rec.mode || ''),
        model: String(rec.model || ''),
        status: rec.status === 'idle' ? 'idle' : 'working',
        live,
        mine: id === meId,
        at: Number(rec.at) || row.mtimeMs,
        claims: claimRows(rec, now),
        props: propRows(rec, meId, now, id === meId ? [] : myAnswers),
      });
    }
    agents.sort((a, b) => Number(b.live) - Number(a.live) || b.at - a.at || String(a.title).localeCompare(String(b.title)));
    const limited = agents.slice(0, MAX_AGENTS);
    markRelations(limited);   // takas/halka işaretleri satır nesnelerine yazılır (kayda değil)
    return { workspace: path.resolve(String(ws || '')), instance: INSTANCE, me: String(meId || ''), updatedAt: now, agents: limited };
  }

  function liveIds(ws) {
    const b = buildBoard(ws, '');
    return b.agents.filter((a) => a.live).map((a) => a.id);
  }

  // forget — bir ajanın izi tümden silinir (sohbet silindi): kayıt dosyası,
  // talepleri ve posta kutusu gider. TTL beklemek gereksiz: kullanıcı o
  // sohbeti bitirdi, defterde "hayalet ajan" kalmasının anlamı yok.
  function forget(ws, id) {
    const key = runKey(ws, id);
    runs.delete(key);
    tryUnlink(agentFile(ws, id));
    try { fs.rmSync(inboxDir(ws, id), { recursive: true, force: true }); } catch { /* yoksay */ }
    return true;
  }

  // ── mesajlar ─────────────────────────────────────────────────────────────

  // deliver — bir mesajı alıcının kutusuna bırakır. `extra` yalnız müzakere
  // alanlarını taşır (id/re/ask/paths/granted/refused); gönderen, hedef ve tür
  // mesajın kendisine aittir, dışarıdan EZİLEMEZ.
  function deliver(ws, from, to, text, kind, extra) {
    const at = nowMs();
    const msg = {
      v: 1,
      from: { id: from.id, title: from.title, kind: from.kind },
      to,
      kind,
      text: String(text == null ? '' : text).slice(0, MSG_TEXT_MAX),
      at,
    };
    if (extra && typeof extra === 'object') {
      for (const k of ['id', 're', 'ask', 'paths', 'granted', 'refused']) {
        if (extra[k] !== undefined) msg[k] = extra[k];
      }
    }
    const dir = inboxDir(ws, to);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, at + '-' + Math.random().toString(36).slice(2, 7) + '.json');
    writeJsonAtomic(file, msg);
    return msg;
  }

  function send(ws, from, to, text, kind) {
    const targets = to === '*' || !to ? liveIds(ws) : [safeId(to)];
    const sent = [];
    for (const t of targets) {
      if (t === from.id) continue;      // kendine mesaj yok
      try { sent.push(deliver(ws, from, t, text, kind).to); } catch (e) { log('collab mesaj yazılamadı: ' + String((e && e.message) || e)); }
    }
    return sent;
  }

  // drainAll — bu ajana gelmiş mesajlar. Kendi kutusunu YALNIZ sahibi okur ve
  // siler: başka süreç aynı dosyayı silmiyor, mesaj iki kez teslim edilmez.
  function drainAll(ws, id) {
    const dir = inboxDir(ws, id);
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return []; }
    names = names.filter((n) => n.endsWith('.json')).sort().slice(0, MSG_MAX);
    const out = [];
    for (const n of names) {
      const file = path.join(dir, n);
      const m = readJson(file);
      tryUnlink(file);
      if (!m || !m.text) continue;
      out.push({
        from: { id: String((m.from && m.from.id) || ''), title: String((m.from && m.from.title) || 'Ajan'), kind: (m.from && m.from.kind) || 'chat' },
        kind: String(m.kind || 'note'),
        text: String(m.text),
        at: Number(m.at) || nowMs(),
        // Müzakere alanları: bunlar olmadan öneri/yanıt ayırt edilemez ve
        // model "kabul ettim" cevabını hangi öneriye bağlayacağını bilemez.
        id: String(m.id || ''),
        re: String(m.re || ''),
        ask: String(m.ask || ''),
        paths: (Array.isArray(m.paths) ? m.paths : []).map(norm).filter(Boolean),
        granted: (Array.isArray(m.granted) ? m.granted : []).map(norm).filter(Boolean),
        refused: (Array.isArray(m.refused) ? m.refused : []).map(norm).filter(Boolean),
      });
    }
    return out;
  }

  // ── koşu tutamacı ────────────────────────────────────────────────────────

  // handle — bir ajan koşusunun defter bağlantısı. Dönen nesne koşu boyunca
  // yaşar; tüm yöntemleri HATA ATMAZ (koordinasyon arızası ajan işini
  // durdurmamalı), yalnız `onEvent` ile görünürlük yayar.
  function handle({ workspace, id, title, kind, parent, runId, mode, model, onEvent = null }) {
    const ws = path.resolve(String(workspace || ''));
    const meId = safeId(id);
    const rec = {
      v: 1,
      id: meId,
      instance: SELF,
      pid: process.pid,
      title: String(title || 'Ajan').slice(0, 70),
      kind: kind === 'subagent' ? 'subagent' : 'chat',
      parent: String(parent || ''),
      runId: String(runId || ''),
      mode: String(mode || ''),
      model: String(model || ''),
      startedAt: nowMs(),
      at: nowMs(),
      status: 'working',
      claims: [],
      props: [],     // dışarı verdiğim öneriler (bekleyen anlaşmalar)
      answers: [],   // gelen önerilere verdiğim yanıtlar (aynı öneri iki kez sorulmasın)
    };
    const key = runKey(ws, meId);
    const prev = runs.get(key);
    // Aynı sohbetin sıradaki turu devralır: talepler (yazdığı dosyalar) ve
    // sürmekte olan öneriler. Bekleyen bir anlaşmayı tur sınırında düşürmek,
    // karşı taraf kabul ettiğinde cevapsız kalmak demekti.
    //
    // Devralma YALNIZ bellekte olmaz: sohbet başka bir pencerede/süreçte
    // yeniden koşuyorsa kayıt DİSKTEN okunur. Aksi hâlde taze koşu, az önce
    // yazılmış dosyanın yazma korumasını ve yanıt bekleyen anlaşmaları sıfırlar:
    // yollar kimse bırakmadığı hâlde sahipsiz görünür, karşı ajanın kabulü
    // cevapsız kalır.
    const seed = prev ? prev.rec : readJson(agentFile(ws, meId));
    if (seed) {
      if (Array.isArray(seed.claims)) rec.claims = seed.claims;
      if (Array.isArray(seed.props)) rec.props = seed.props;
      if (Array.isArray(seed.answers)) rec.answers = seed.answers;
    }
    // `running` ayrımı şart: koşu bitince kayıt BELLEKTE kalır (bir sonraki tur
    // talepleri devralsın) ama artık "canlı" sayılmaz — yoksa bitmiş bir ajan
    // defterde sonsuza dek "çalışıyor" görünür ve başkalarını engellerdi.
    runs.set(key, { rec, ws, id: meId, running: true });

    let lastTouch = 0;
    const announceAt = new Map();   // path → son duyuru anı

    function persist() {
      try {
        fs.mkdirSync(agentsDir(ws), { recursive: true });
        writeJsonAtomic(agentFile(ws, meId), rec);
      } catch (e) { log('collab kaydı yazılamadı: ' + String((e && e.message) || e)); }
    }

    function fire(event, payload) {
      if (typeof onEvent !== 'function') return;
      try { onEvent(event, payload); } catch { /* istemci gitti */ }
    }

    function board() { return buildBoard(ws, meId); }
    const emitBoard = (reason) => fire('collab', { reason, board: board() });

    // touch — kalp atışı. Diske yazma seyreltilir (TOUCH_MS): her turda bir
    // yazma, yavaş diskte koşuyu gereksiz yere bekletirdi.
    function touch(status) {
      try {
        const t = nowMs();
        rec.at = t;
        if (status) rec.status = status;
        if (t - lastTouch < TOUCH_MS) return;
        lastTouch = t;
        persist();
      } catch { /* yoksay */ }
    }

    // claim — yolları talep et. Çakışma varsa (ve `force` değilse) HİÇBİRİ
    // alınmaz: kısmi talep, "yarısı yazıldı" durumundan daha kötüdür.
    function claim(paths, opts = {}) {
      try {
        const list = (Array.isArray(paths) ? paths : [paths]).map(norm).filter(Boolean);
        if (!list.length) return { ok: false, error: 'yol verilmedi', granted: [], conflicts: [] };
        const now = nowMs();
        const b = buildBoard(ws, meId);
        const others = otherLive(ws, meId, now, b);
        const conflicts = [];
        for (const p of list) {
          for (const a of others) {
            for (const c of a.claims) {
              if (c.expired) continue;
              if (overlaps(p, c.path)) conflicts.push({ path: p, held: c.path, by: { id: a.id, title: a.title }, intent: c.intent, kind: c.kind, at: c.at });
            }
          }
        }
        if (conflicts.length && opts.force !== true) return { ok: false, granted: [], conflicts };
        if (conflicts.length && opts.force === true) {
          for (const c of conflicts) {
            fire('collab', { reason: 'takeover', board: b, takeover: c });
            try { deliver(ws, rec, c.by.id, '«' + rec.title + '» senin tuttuğun ' + c.held + ' yolunu devraldı (gerekçe: ' + String(opts.intent || 'belirtilmedi') + '). Dosyayı yeniden okumadan yazma.', 'notify'); } catch { /* yoksay */ }
          }
        }
        const kindOf = ['edit', 'build', 'read'].includes(String(opts.kind)) ? String(opts.kind) : 'edit';
        const ttl = kindOf === 'read' ? CLAIM_TTL_MS / 2 : CLAIM_TTL_MS;
        const granted = [];
        for (const p of list) {
          const existing = rec.claims.find((c) => norm(c.path) === p);
          const row = { path: p, kind: kindOf, intent: String(opts.intent || '').slice(0, 200), at: now, until: now + ttl };
          if (existing) Object.assign(existing, row);
          else rec.claims.push(row);
          granted.push(p);
        }
        rec.status = 'working';
        rec.at = now;
        persist();
        // Duyuru: yalnız başka CANLI ajan varsa ve aynı yollar için son
        // duyurudan yeterince zaman geçtiyse (mesaj yağmuru olmasın).
        if (others.length) {
          const fresh = granted.filter((p) => now - (announceAt.get(p) || 0) > ANNOUNCE_GAP_MS);
          for (const p of fresh) announceAt.set(p, now);
          if (fresh.length) {
            const line = '«' + rec.title + '» şu yolları talep etti: ' + fresh.join(', ')
              + (opts.intent ? ' — ' + String(opts.intent).slice(0, 200) : '')
              + '. Buralara yazma; ihtiyacın varsa collab action:"message" ile isteyin.';
            try { for (const a of others) deliver(ws, rec, a.id, line, kindOf === 'read' ? 'notify' : 'announce'); } catch { /* yoksay */ }
          }
        }
        emitBoard('claim');
        return { ok: true, granted, conflicts: [] };
      } catch (e) {
        log('collab claim hatası: ' + String((e && e.message) || e));
        return { ok: false, error: String((e && e.message) || e), granted: [], conflicts: [] };
      }
    }

    // release — yolları bırak (`paths` boş/verilmezse hepsi).
    function release(paths) {
      try {
        const list = (Array.isArray(paths) ? paths : (paths ? [paths] : [])).map(norm).filter(Boolean);
        const before = rec.claims.length;
        rec.claims = list.length ? rec.claims.filter((c) => !list.some((p) => overlaps(p, c.path))) : [];
        const dropped = before - rec.claims.length;
        rec.at = nowMs();
        persist();
        process.nextTick(() => emitBoard('release'));
        return { ok: true, released: dropped, remaining: rec.claims.map((c) => norm(c.path)) };
      } catch (e) {
        log('collab release hatası: ' + String((e && e.message) || e));
        return { ok: false, released: 0, remaining: [] };
      }
    }

    // guard — yazma kapısı. ENGEL: CANLI başka ajanın `edit`/`build` talebi,
    // ya da başka ajanın EN SON yazdığı yolun koruma süresi (turu bitse bile —
    // yarım kalan düzenleme ezilmesin). UYARI: yalnız talep almış yazmamış
    // ajanın hakkı, `read` talebi (okuyanı engellemek felç olur).
    // Aynı ajan engellenen yolu bir sonraki yazmada yeniden denerse (kararını
    // kullanıcı verdi diye) engel sürer — bilinçli: sessiz ezme yok.
    function guard(paths, opts = {}) {
      try {
        const list = (Array.isArray(paths) ? paths : [paths]).map(norm).filter(Boolean);
        if (!list.length) return { ok: true, blocked: [], warnings: [] };
        const now = nowMs();
        const b = buildBoard(ws, meId);
        const blocked = [];
        const warnings = [];
        for (const p of list) {
          for (const a of b.agents) {
            if (a.id === meId) continue;
            for (const c of a.claims) {
              if (c.expired || !overlaps(p, c.path)) continue;
              const entry = { path: p, held: c.path, by: { id: a.id, title: a.title, kind: a.kind }, intent: c.intent, kind: c.kind, at: c.at, live: a.live, tool: String(opts.tool || ''), wrote: c.note };
              // ENGEL: canlı ajanın taze düzenleme/derleme hakkı,
              //     VEYA başka ajanın EN SON yazdığı yolun koruma süresi
              //     içindeyiz — tur bitse bile bu dosyaya ikinci bir el
              //     sürmez, yarım kalan düzenleme ezilmesin.
              // UYARI: yalnız okuma hakkı (okuyanı engellemek felç olur).
              const writeKind = c.kind === 'edit' || c.kind === 'build';
              const postWrite = c.note && now - (Number(c.note) || 0) < POST_WRITE_HOLD_MS;
              if (writeKind && (a.live || postWrite)) blocked.push(entry);
              else warnings.push(entry);
            }
          }
        }
        if (blocked.length) fire('collab', { reason: 'blocked', board: b, blocked });
        // Uyarı verilen talepleri devral: defter tek gerçeği anlatsın.
        for (const w of warnings) {
          try { deliver(ws, rec, w.by.id, '«' + rec.title + '» ' + w.path + ' yolunu devraldı (senin talebin: ' + w.kind + ', ' + relTime(w.at, now) + ').', 'notify'); } catch { /* yoksay */ }
        }
        return { ok: blocked.length === 0, blocked, warnings };
      } catch (e) {
        log('collab guard hatası: ' + String((e && e.message) || e));
        return { ok: true, blocked: [], warnings: [] };
      }
    }

    // guardCommand — kabuk komutları için kaba ama DÜRÜST süzgeç. İki adım:
    //   (1) komut diske YAZMA niyeti taşımıyorsa (salt-okunur inceleme: `node
    //       --check`, `type`, `Get-Item`, `findstr`, `git diff`) HİÇ engellenmez:
    //       ajan tutulan dosyayı okuyabilmeli, yoksa kör kalır;
    //   (2) yazma niyeti varsa ve metinde BAŞKA bir canlı ajanın tuttuğu yol adı
    //       geçiyorsa durdurulur. Kabuğun neye yazacağını kesin bilemeyiz;
    //       bildiğimiz tek ipucu metindir.
    function guardCommand(command) {
      try {
        const text = String(command || '').replace(/\\/g, '/');
        if (!text.trim()) return { ok: true, blocked: [] };
        if (!commandWrites(text)) return { ok: true, blocked: [] };
        const b = buildBoard(ws, meId);
        const now = nowMs();
        const blocked = [];
        for (const a of b.agents) {
          if (a.id === meId) continue;
          // Korumalı: canlı ajanın hakkı ya da en son yazdığı yolun koruma
          // süresi içinde olması (bkz. guard) — komutla ezme de engellenir.
          const protectedAg = a.live || a.claims.some((c) => c.note && now - c.note < POST_WRITE_HOLD_MS);
          if (!protectedAg) continue;
          for (const c of a.claims) {
            if (c.expired || (c.kind !== 'edit' && c.kind !== 'build')) continue;
            // Yalnız dosya gibi görünen yollar (uzantılı) aranır: `src` gibi
            // kısa dizin adları her komutta yanlış eşleşirdi.
            if (!/\.[A-Za-z0-9]{1,6}$/.test(c.path)) continue;
            if (c.note && now - c.note >= POST_WRITE_HOLD_MS) continue;
            if (a.live || c.note) {
              if (text.includes(c.path)) blocked.push({ path: c.path, held: c.path, by: { id: a.id, title: a.title, kind: a.kind }, intent: c.intent, kind: c.kind, at: c.at, live: true });
            }
          }
        }
        if (blocked.length) fire('collab', { reason: 'blocked', board: b, blocked });
        return { ok: blocked.length === 0, blocked };
      } catch (e) {
        log('collab guardCommand hatası: ' + String((e && e.message) || e));
        return { ok: true, blocked: [] };
      }
    }

    // reserve — yazma ÖNCESİ rezervasyon. Yazma kapısı açıldıktan hemen sonra,
    // henüz HİÇBİR bayt diske gitmeden çalışır. Bu, kapının gerçek güvencesidir:
    // iki ajan aynı anda aynı dosyaya yazmaya kalkarsa ikincisi bu talebe çarpar.
    // Talep yalnız yazma SONRASI işaretlenirse aradaki yarışta iki yazma da
    // geçer ve kaybolan güncelleme tam da o pencerede olur.
    // Duyuru burada YAPILMAZ: yazma başarısız olabilir (eşleşme yok, yol
    // reddedildi); o durumda "değiştirdi" demek yalan olurdu — duyuruyu
    // yazma sonrası `noteWrite` yapar. Rezervasyon ise dürüsttür: yol üzerinde
    // gerçekten çalışıyoruz.
    function reserve(paths, tool) {
      try {
        const list = (Array.isArray(paths) ? paths : [paths]).map(norm).filter(Boolean);
        if (!list.length) return;
        const now = nowMs();
        for (const p of list) {
          const existing = rec.claims.find((c) => norm(c.path) === p);
          const row = {
            path: p,
            kind: 'edit',
            // Elde gerekçe varsa korunur (modelin yazdığı bir satır), yoksa
            // araç adından okunur bir gerekçe üretilir.
            intent: String((existing && existing.intent) || (tool ? tool + ' ile değiştiriliyor' : 'değiştiriliyor')).slice(0, 200),
            at: now,
            until: now + WRITE_TTL_MS,
          };
          if (existing) Object.assign(existing, row);
          else rec.claims.push(row);
        }
        rec.status = 'working';
        rec.at = now;
        persist();
        process.nextTick(() => emitBoard('reserve'));
      } catch (e) { log('collab reserve hatası: ' + String((e && e.message) || e)); }
    }

    // noteWrite — başarılı bir yazmadan sonra yolu tazeler ve değişikliği
    // DUYURUR. Model bunu elle çağırmak zorunda değildir: "ben bunu
    // değiştiriyorum" bildirimi araç yolundan KENDİLİĞİNDEN çıkar.
    function noteWrite(paths, tool, intent) {
      try {
        const list = (Array.isArray(paths) ? paths : [paths]).map(norm).filter(Boolean);
        if (!list.length) return;
        const now = nowMs();
        for (const p of list) {
          const existing = rec.claims.find((c) => norm(c.path) === p);
          const row = { path: p, kind: 'edit', intent: String(intent || (tool ? tool + ' ile değiştirildi' : '')).slice(0, 200), at: now, until: now + WRITE_TTL_MS, note: now };
          if (existing) Object.assign(existing, row);
          else rec.claims.push(row);
        }
        rec.status = 'working';
        rec.at = now;
        persist();
        const b = buildBoard(ws, meId);
        const others = otherLive(ws, meId, now, b);
        if (others.length) {
          const fresh = list.filter((p) => now - (announceAt.get(p) || 0) > ANNOUNCE_GAP_MS);
          for (const p of fresh) announceAt.set(p, now);
          if (fresh.length) {
            const line = '«' + rec.title + '» ' + (tool || 'araç') + ' ile şu yolları değiştirdi: ' + fresh.join(', ')
              + '. Okuduğun bağlam bayat olabilir — yazmadan önce yeniden okuyun.';
            for (const a of others) { try { deliver(ws, rec, a.id, line, 'notify'); } catch { /* yoksay */ } }
          }
        }
        process.nextTick(() => emitBoard('write'));
      } catch (e) { log('collab noteWrite hatası: ' + String((e && e.message) || e)); }
    }

    // ── müzakere: öneri ve yanıt ─────────────────────────────────────────────
    //
    // Talep etmek yetmez: yol başkasının elindeyse ANLAŞMAK gerekir. Öneri
    // kayıtlı bir istektir (kimlikli, süreli, defterde görünür) ve yanıtı bir
    // söz değil EYLEMDİR — kabul eden, tuttuğu yolu o anda bırakır. Böylece iki
    // ajan arasındaki anlaşma tur tur konuşmaya değil, tek bir yanıta bağlanır
    // (bkz. dosya başlığı → ANLAŞMA).

    // trimProps — kayıt şişmesin: yanıtlanmış/geri çekilmiş öneriler PRUNE_MS
    // sonra düşer, kalanlar PROP_MAX ile sınırlanır.
    //
    // Süresi geçen öneri ANINDA SİLİNMEZ: yalnız durumu 'expired' yazılır,
    // temizlik PRUNE_MS sonra olur. Silmek "bir şey istedim ve cevap gelmedi"
    // bilgisini yok ederdi ve ajan aynı yolu — bu kez kimse tutmuyorsa bile —
    // sonsuz kez istemeye devam ederdi. Cevapsızlık bir SONUÇTUR, görünmelidir.
    function trimProps() {
      const t = nowMs();
      rec.props = (Array.isArray(rec.props) ? rec.props : []).filter((p) => {
        if (!p || !p.id) return false;
        if (String(p.state || 'pending') === 'pending') {
          if ((Number(p.until) || 0) > t) return true;
          p.state = 'expired';
          p.stateAt = t;
          return true;
        }
        return t - (Number(p.stateAt) || Number(p.at) || 0) < PRUNE_MS;
      }).slice(-PROP_MAX);
      rec.answers = (Array.isArray(rec.answers) ? rec.answers : []).slice(-ANSWER_MAX);
    }

    // propose — karşı ajandan yol ister. Üç dürüstlük kuralı:
    //   · hedef CANLI değilse öneri KURULMAZ: yanıtlayacak kimse yok ve bitmiş
    //     ajanın yolu zaten kimseyi engellemez — o yolu doğrudan talep edebilir,
    //   · hedef o yolu TUTMUYORSA öneri kurulmaz: istenecek bir şey yok,
    //   · yalnız gerçekten tuttuğu yollar önerilir; gerisi "zaten serbest"
    //     diye bildirilir. Boşa geçen tur, beklemekten ucuz değildir.
    function propose(opts = {}) {
      try {
        const to = safeId(opts.to);
        if (!to || to === meId) return { ok: false, error: 'hedef ajan kimliği gerekli (`to`).' };
        const list = (Array.isArray(opts.paths) ? opts.paths : [opts.paths]).map(norm).filter(Boolean);
        if (!list.length) return { ok: false, error: 'istediğin yolları `paths` ile yaz.' };
        const ask = ASKS.includes(String(opts.ask)) ? String(opts.ask) : 'release';
        const now = nowMs();
        const b = buildBoard(ws, meId);
        const target = b.agents.find((a) => a.id === to);
        if (!target || !target.live) {
          // Hedef koşmuyorsa iki durum var ve ikisi ÇOK farklı: (a) ajanın yolu
          // yalnız bir TALEPse kimseyi engellemiyor — o yolu doğrudan alabilir;
          // (b) yol yeni YAZILDIĞI için koruma altındaysa yazma kapısı hâlâ
          // kapalı. "Doğrudan claim et" demek ikinci durumda yanlış (ve sinir
          // bozucu) olurdu: claim geçer ama yazma yine reddedilir.
          const held = target ? target.claims.filter((c) => !c.expired && c.note && now - c.note < POST_WRITE_HOLD_MS && list.some((p) => overlaps(p, c.path))) : [];
          const title = target ? '«' + target.title + '»' : to;
          const err = held.length
            ? title + ' artık koşmuyor ama bu yolu yeni yazdı: yazma koruması ~' + Math.max(1, Math.ceil((POST_WRITE_HOLD_MS - (now - held[0].note)) / 60000)) + ' dk sonra kalkar ve yanıtlayacak kimse olmadığı için anlaşma kurulamaz. Ya başka dosyada çalış, ya koruma kalkınca al.'
            : title + ' şu an canlı değil — yanıtlayacak kimse yok. Bitmiş ajanın yolu kimseyi engellemez; `collab action:"claim"` ile doğrudan al.';
          return { ok: false, error: err, live: liveIds(ws), held };
        }
        const held = [], free = [];
        for (const p of list) {
          const hit = target.claims.some((c) => !c.expired && (c.kind === 'edit' || c.kind === 'build') && overlaps(p, c.path));
          (hit ? held : free).push(p);
        }
        if (!held.length) {
          return {
            ok: false,
            error: '«' + target.title + '» bu yolların hiçbirini tutmuyor (' + free.join(', ') + '): istemek yerine doğrudan `collab action:"claim"` et.',
            free,
          };
        }
        const intent = String(opts.intent || '').slice(0, 200);
        const ttl = Math.min(Math.max(Number(opts.ttl) || PROP_TTL_MS, 30000), PROP_TTL_MS);
        const row = { to, ask, paths: held, free, intent, at: now, until: now + ttl, state: 'pending' };
        // Aynı hedefe, aynı yollardan biri için bekleyen öneri varsa onu
        // TAZELE: yeni kimlik üretmek iki tarafı karıştırır, çünkü karşı taraf
        // elindeki id ile yanıtlayacaktır.
        const dup = (rec.props || []).find((p) => p && p.to === to && String(p.state || 'pending') === 'pending'
          && (Array.isArray(p.paths) ? p.paths : []).some((x) => held.includes(norm(x))));
        const dupAt = dup ? (Number(dup.at) || 0) : 0;
        let id;
        if (dup) { Object.assign(dup, row); id = dup.id; }
        else { id = 'o' + now.toString(36) + Math.random().toString(36).slice(2, 5); rec.props.push(Object.assign({ id }, row)); }
        trimProps();
        rec.at = now;
        persist();
        const line = '«' + rec.title + '» senden şu yolları istiyor: ' + held.join(', ')
          + ' (' + askText(ask) + ')' + (intent ? ' — ' + intent : '')
          + '. Yanıtın bir söz değil EYLEMDİR: `collab action:"respond" id:"' + id + '" verdict:"accept"` dersen tuttuğun yol o anda bırakılır; `decline` ya da `counter` de geçerli.';
        // Tazeleme TAZE bir öneriyse mesaj gider; az önce aynı öneri kurulduysa
        // tekrar göndermek yalnız gürültüdür (öneri defterde zaten görünür).
        if (!dup || now - dupAt > ANNOUNCE_GAP_MS) {
          deliver(ws, rec, to, line, 'propose', { id, ask, paths: held, intent });
        }
        process.nextTick(() => emitBoard('propose'));
        return { ok: true, id, to, title: target.title, ask, held, free, until: row.until, refreshed: !!dup };
      } catch (e) {
        log('collab propose hatası: ' + String((e && e.message) || e));
        return { ok: false, error: String((e && e.message) || e) };
      }
    }

    // respond — gelen öneriye yanıt. Yanıt EYLEME bağlıdır:
    //   accept  → istenen yolları hemen bırakır (yazma sonrası koruma dahil),
    //   counter → yalnız `paths` ile verdiği kısmı bırakır (kısmi anlaşma),
    //   decline → hiçbir şey bırakmaz; gerekçe karşı tarafa gider.
    // `share` önerisinde kabul YOL BIRAKMAZ: isteyen yalnız okumak istiyordu.
    function respond(opts = {}) {
      try {
        const id = String(opts.id || '').trim();
        const verdict = String(opts.verdict || '').trim().toLowerCase();
        if (!id) return { ok: false, error: 'hangi öneriye yanıt verdiğini `id` ile yaz (defterde ve gelen mesajda görünür).' };
        if (!VERDICTS.includes(verdict)) return { ok: false, error: 'verdict accept | decline | counter olmalı.' };
        const now = nowMs();
        const b = buildBoard(ws, meId);
        let from = null, prop = null;
        for (const a of b.agents) {
          if (a.id === meId) continue;
          const hit = a.props.find((p) => p.id === id && p.to === meId && p.state === 'pending' && !p.expired);
          if (hit) { from = a; prop = hit; break; }
        }
        if (!prop) {
          const mineRow = b.agents.find((a) => a.id === meId);
          const own = !!(mineRow && mineRow.props.some((p) => p.id === id));
          return {
            ok: false,
            error: own
              ? 'bu öneri senin: kendi önerine sen yanıt veremezsin, yanıtı karşı taraf verir.'
              : 'bu kimlikte SENİN yanıtını bekleyen bir öneri yok — süresi geçmiş ya da yanıtlanmış olabilir (`collab action:"status"` ile deftere bak).',
          };
        }
        const asked = prop.paths.map(norm).filter(Boolean);
        const offer = (Array.isArray(opts.paths) ? opts.paths : (opts.paths ? [opts.paths] : [])).map(norm).filter(Boolean);
        if (verdict === 'counter' && !offer.length) return { ok: false, error: 'counter için hangi yolları vereceğini `paths` ile yaz (verdiğin yol o anda bırakılır).' };
        const give = verdict === 'counter' ? offer : (verdict === 'accept' && prop.ask !== 'share' ? asked : []);
        const reason = String(opts.text || '').trim().slice(0, 300);
        // Yanıtın EYLEM kısmı: yol(lar) burada bırakılır. Kayıt silindiğinde
        // yazma sonrası koruma (`note`) de gider — bırakmak gerçekten bırakmaktır.
        const granted = [];
        for (const p of give) {
          const before = rec.claims.length;
          rec.claims = rec.claims.filter((c) => !overlaps(p, c.path));
          if (rec.claims.length < before) granted.push(p);
        }
        // Verilmeyen yol AÇIKÇA söylenir. `accept` için eskiden boş liste
        // dönüyordu; kabul eden taraf yolu artık TUTMUYORSA (talebini bırakmış
        // ya da süresi geçmiş) bu, "bıraktım" iddiasının YALAN olması demekti:
        // isteyen taraf yolu boş sanıp yazmaya girişir ve kapıda reddedilir.
        // Paylaşım kabulünde hiçbir şey verilmediği için orada liste boş KALIR.
        const refused = (verdict === 'accept' && prop.ask === 'share')
          ? []
          : asked.filter((p) => !granted.some((g) => overlaps(p, g)));
        rec.answers = (Array.isArray(rec.answers) ? rec.answers : []).filter((x) => x && x.id !== id);
        rec.answers.push({ id, from: from.id, verdict, at: now, granted });
        rec.status = 'working';
        rec.at = now;
        trimProps();
        persist();
        const me = '«' + rec.title + '»';
        let line;
        if (verdict === 'accept' && prop.ask === 'share') {
          line = me + ' önerini kabul etti: ' + (asked.join(', ') || '—') + ' için OKUMA serbest. Yol bırakılmadı (yazma yok): oku, ama yazma.';
        } else if (verdict === 'accept' && !granted.length) {
          // "Kabul ettim" ile "bıraktım" aynı şey DEĞİLDİR. Yol artık tutulmuyorsa
          // (talep bırakılmış ya da süresi geçmiş) bırakılacak bir şey yoktu ve
          // isteyen tarafa "yol boş" demek yanıltıcı olurdu — üçüncü bir ajan
          // orayı almış olabilir.
          line = me + ' önerini KABUL ETTİ ama ' + (asked.join(', ') || '—') + ' yollarını ARTIK TUTMUYOR'
            + (refused.length ? ' (' + refused.join(', ') + ')' : '') + ': talep bırakılmış ya da süresi geçmiş olabilir.'
            + ' Yolun boş olduğunu VARSAYMA — yazmadan önce `collab action:"claim"` ile al; başkası tutuyorsa öneri yeniden kurulur.';
        } else if (verdict === 'accept') {
          line = me + ' önerini KABUL ETTİ ve şu yolları BIRAKTI: ' + (granted.join(', ') || asked.join(', '))
            + '. Yol artık boş — dosyayı YENİDEN OKU (bağlamın bayat), sonra `collab action:"claim"` ile al ve yaz.';
        } else if (verdict === 'counter') {
          line = me + ' önerini karşı teklifle yanıtladı: ' + (refused.length ? refused.join(', ') + ' VERİLMEDİ; ' : '')
            + (granted.length ? granted.join(', ') + ' BIRAKILDI — alabilirsin. ' : 'verecek yol bulunamadı. ')
            + 'Yol(lar)ı yeniden okuyup claim et.';
        } else {
          line = me + ' önerini REDDETTİ: ' + (asked.join(', ') || '—') + ' bırakılmayacak.'
            + (reason ? ' Gerekçe: ' + reason : '') + ' Bu yolları beklemek yerine başka dosyalarda çalış.';
        }
        deliver(ws, rec, from.id, line, verdict === 'accept' ? 'accept' : verdict === 'counter' ? 'counter' : 'decline',
          { re: id, ask: prop.ask, paths: asked, granted, refused });
        process.nextTick(() => emitBoard('respond'));
        return { ok: true, verdict, id, to: from.id, title: from.title, ask: prop.ask, asked, granted, refused, released: rec.claims.length };
      } catch (e) {
        log('collab respond hatası: ' + String((e && e.message) || e));
        return { ok: false, error: String((e && e.message) || e) };
      }
    }

    // retract — kurduğun bekleyen öneriyi GERİ ÇEKMEK. Müzakere tek yönlü
    // olamaz: işi biten, yolu başka yoldan çözen ya da kendi payına düşen
    // dosyalara geçen ajan bekleyen teklifini iptal edebilmelidir. Aksi hâlde
    // karşı taraf, artık KİMSENİN istemediği bir yolu dakikalarca "isteniyor"
    // diye taşır; kabul ederse yol boşuna el değiştirir ve kabul eden tarafın
    // cevabı, cevaplayacak soruyu kalmamış bir anlaşmaya harcanır.
    //
    // `id` verilmezse bekleyen TÜM öneriler geri çekilir (koşu bitiyorsa tek
    // çağrıyla masa temizlenir). Karşı tarafa mesaj gider: sessiz iptal, yanıt
    // yazmakta olan ajanı boşa çalıştırırdı.
    function retract(opts = {}) {
      try {
        const id = String(opts.id || '').trim();
        const now = nowMs();
        const all = Array.isArray(rec.props) ? rec.props : [];
        const pending = all.filter((p) => p && p.id && String(p.state || 'pending') === 'pending'
          && (Number(p.until) || 0) > now);
        const targets = id ? pending.filter((p) => p.id === id) : pending;
        if (!targets.length) {
          // Dürüst ayrım: her "geri çekilemedi" aynı sebep değil.
          let error;
          if (!id) {
            error = all.length
              ? 'bekleyen önerin yok — geri çekilecek bir şey kalmamış (kayıtlı öneri: ' + all.length + '; `collab action:"status"` ile durumlarına bak).'
              : 'henüz bir öneri kurmadın, geri çekilecek bir şey yok.';
          } else {
            const row = all.find((p) => p && p.id === id);
            const state = row ? String(row.state || 'pending') : '';
            error = !row
              ? 'bu kimlikte SENİN önerin yok — `collab action:"status"` ile deftere bak (geri çekme yalnız KENDİ önerilerin içindir).'
              : (state === 'pending' && (Number(row.until) || 0) <= now)
                ? 'bu önerinin süresi zaten geçti (yanıt gelmedi) — geri çekilecek bir şey yok; yolu hâlâ istiyorsan yeniden öner.'
                : 'bu öneri zaten kapanmış (' + (state || 'bilinmiyor') + '): geri çekmenin anlamı kalmadı.';
          }
          return { ok: false, error };
        }
        const rows = [];
        for (const p of targets) {
          p.state = 'retracted';
          p.stateAt = now;
          const paths = (Array.isArray(p.paths) ? p.paths : []).map(norm).filter(Boolean);
          try {
            deliver(ws, rec, p.to, '«' + rec.title + '» bekleyen önerisini GERİ ÇEKTİ: ' + (paths.join(', ') || '—')
              + ' artık istenmiyor — yolu tutmaya devam et, yanıt yazmana gerek yok. (İş bitti ya da başka yoldan çözüldü.)',
            'retract', { re: p.id, ask: p.ask, paths });
          } catch { /* yoksay: iptal mesajı gitmese de öneri kapandı */ }
          rows.push({ id: p.id, to: p.to, paths });
        }
        trimProps();
        rec.at = now;
        persist();
        process.nextTick(() => emitBoard('retract'));
        return { ok: true, count: rows.length, ids: rows.map((r) => r.id), rows };
      } catch (e) {
        log('collab retract hatası: ' + String((e && e.message) || e));
        return { ok: false, error: String((e && e.message) || e) };
      }
    }

    function message(to, text, kind) {
      try {
        const body = String(text || '').trim();
        if (!body) return { ok: false, error: 'mesaj boş' };
        const k = ['note', 'request', 'release', 'handoff'].includes(String(kind)) ? String(kind) : 'note';
        // Hedef: kimlik verilmişse o ajan; boş ya da "*" ise TÜM canlı ajanlar.
        // `safeId('*')` joker işaretini silip 'ajan' üreteceği için joker
        // ayrımı safeId'DEN ÖNCE yapılır (yoksa yayın sessizce kaybolurdu).
        const raw = String(to == null ? '' : to).trim();
        const target = (raw === '' || raw === '*' || raw.toLowerCase() === 'all') ? '*' : safeId(raw);
        const sent = send(ws, rec, target, body, k);
        const all = target === '*';
        return {
          ok: sent.length > 0,
          to: sent,
          error: sent.length ? '' : (all ? 'canlı ajan yok (yalnız sen çalışıyorsun)' : 'hedef ajan canlı değil — `collab action:"status"` ile canlı ajanları gör'),
        };
      } catch (e) {
        log('collab message hatası: ' + String((e && e.message) || e));
        return { ok: false, error: String((e && e.message) || e) };
      }
    }

    function inbox() {
      try {
        const list = drainAll(ws, meId);
        if (!list.length) return list;
        // Gelen YANITLAR kendi önerimin durumunu kapatır: bekleyen bir anlaşma
        // "kabul edildi" olarak işaretlenmezse defter yalan söyler ve ajan aynı
        // yolu sonsuza dek ister durur.
        let changed = false;
        for (const m of list) {
          if (!m.re) continue;
          const row = (rec.props || []).find((p) => p && p.id === m.re);
          if (!row) continue;
          if (m.kind === 'accept') row.state = 'accepted';
          else if (m.kind === 'counter') row.state = 'countered';
          else if (m.kind === 'decline') row.state = 'declined';
          else continue;
          row.stateAt = m.at;
          if (m.granted.length) row.granted = m.granted;
          changed = true;
        }
        // ANLAŞMANIN TESLİMİ: kabul edilen yol SANA ayrılır. Bunu karşı taraf
        // yapamaz (her ajan yalnız kendi dosyasını yazar) ama SEN yapabilirsin —
        // ve yapmalısın: kabul ile senin yazman arasındaki boşlukta üçüncü bir
        // ajan yolu kaparsa anlaşma kâğıt üstünde kalırdı. `share` kabulünde
        // yol ayrılmaz (isteyen yalnız okumak istiyordu).
        for (const m of list) {
          if (m.kind !== 'accept' || !m.granted.length || m.ask === 'share') continue;
          const b = buildBoard(ws, meId);
          for (const p of m.granted) {
            const taken = b.agents.some((a) => a.id !== meId && a.claims.some((c) => !c.expired && (c.kind === 'edit' || c.kind === 'build') && overlaps(p, c.path)));
            if (taken) continue;   // üçüncü el girmiş: alma, uyarı yeter
            const existing = (rec.claims || []).find((c) => norm(c.path) === p);
            const row = { path: p, kind: 'edit', intent: 'anlaşma ile devredildi («' + (m.from.title || 'Ajan') + '» kabul etti)', at: nowMs(), until: nowMs() + CLAIM_TTL_MS };
            if (existing) Object.assign(existing, row);
            else rec.claims.push(row);
            changed = true;
          }
        }
        if (changed) {
          rec.at = nowMs();
          persist();
          process.nextTick(() => emitBoard('agreement'));
        }
        fire('collab_message', { messages: list });
        return list;
      } catch { return []; }
    }

    // finish — koşu bitti: durum "boşta"ya düşer (kalp atışı durur, kayıt
    // PRUNE_MS sonra temizlenir). Talepler SİLİNMEZ: biten ajanın yazdığı
    // dosyayı sıradaki ajan bilmeli ("X 2 dk önce burayı yazmıştı" uyarısı).
    function finish(status) {
      try {
        rec.status = 'idle';
        rec.endedAt = nowMs();
        rec.at = nowMs();
        persist();
        const entry = runs.get(key);
        if (entry) entry.running = false;   // kayıt bellekte kalır (talepleri devredilir) ama artık canlı değil
        process.nextTick(() => emitBoard('finish'));
      } catch { /* yoksay */ }
      return true;
    }

    // leave — ajan tamamen ortadan kalktığında (sohbet silindi) kayıt ve
    // talepler gider; kimse ölü bir ajanın talebiyle uğraşmasın.
    function leave() {
      runs.delete(key);
      tryUnlink(agentFile(ws, meId));
      try { fs.rmSync(inboxDir(ws, meId), { recursive: true, force: true }); } catch { /* yoksay */ }
      emitBoard('leave');
    }

    // Sohbet kapandığında/hiç koşmayacaksa uygulama kapanışında da anlamlı.
    if (!prev) { try { fs.mkdirSync(agentsDir(ws), { recursive: true }); writeJsonAtomic(agentFile(ws, meId), rec); } catch (e) { log('collab kaydı yazılamadı: ' + String((e && e.message) || e)); } }

    return {
      id: meId, title: rec.title, kind: rec.kind, workspace: ws,
      touch, claim, release, guard, guardCommand, reserve, noteWrite, propose, respond, retract, message, inbox, board, finish, leave,
      emitBoard,
    };
  }

  return { handle, board: (ws, id) => buildBoard(ws, id), forget, INSTANCE };
}

// ── metinler (araç sonucu + sisteme giden notlar) ────────────────────────────
//
// Bu metinler TEK yerde durur: hem `collab` aracının çıktısı hem de yazma
// kapısının hata metni aynı sözleşmeyi anlatsın (model her iki yoldan aynı
// talimatı okur).

// relLeft — bir önerinin ömründen kalan süre ("son 3 dk"). Ajanın beklemesi
// gerekip gerekmediğine karar vermesi için yaş değil KALAN süre anlamlıdır.
function relLeft(until, now) {
  const d = Math.max(0, (Number(until) || 0) - (now || nowMs()));
  if (!d) return 'süresi geçti';
  if (d < 60000) return 'son ' + Math.round(d / 1000) + ' sn';
  return 'son ' + Math.round(d / 60000) + ' dk';
}

// negotiationLines — defterin MÜZAKERE bölümü. İki soruya cevap verir: "benden
// ne bekleniyor" (yanıt verilecek öneriler) ve "ben neyi bekliyorum" (yanıtı
// gelmemiş önerilerim). Yanıt çağrısı HAZIR yazılır: modelin kimlik uydurması
// ya da tur harcayarak doğru eylemi tahmin etmesi gerekmez.
function negotiationLines(board, meId) {
  const now = nowMs();
  const titleOf = (id) => {
    const a = board.agents.find((x) => x.id === id);
    return a ? '«' + a.title + '»' : id;
  };
  const incoming = [], outgoing = [], dead = [];
  for (const a of board.agents) {
    for (const p of (a.props || [])) {
      if (a.id === meId) {
        if (p.state === 'pending' && !p.expired) outgoing.push(p);
        // Cevapsız düşen KENDİ önerisi: bekleyen listesine karıştırılmaz (artık
        // beklenmiyor) ama sessizce de yutulmaz — "sordum, cevap gelmedi"
        // bilgisi ajanın ne yapacağını belirler (yeniden sor / vazgeç).
        else if ((p.state === 'expired' || p.state === 'pending') && p.expired) dead.push(p);
      } else if (String(p.to) === String(meId) && meId && p.state === 'pending' && !p.expired) {
        incoming.push({ p, a });
      }
    }
  }
  const out = [];
  if (incoming.length) {
    out.push('');
    out.push('SENDEN YANIT BEKLENİYOR (' + incoming.length + ') — yanıtsız bırakmak karşı ajanı bekletir:');
    for (const { p, a } of incoming) {
      out.push('  · ' + titleOf(a.id) + ' → ' + (p.paths.join(', ') || '—') + ' (' + askText(p.ask) + ', ' + relTime(p.at, now) + ', ' + relLeft(p.until, now) + ')'
        + (p.intent ? ' — ' + p.intent : ''));
      out.push('      kabul: `collab action:"respond" id:"' + p.id + '" verdict:"accept"`'
        + ' · red: verdict:"decline" text:"<gerekçe>"'
        + ' · karşı teklif: verdict:"counter" paths:["<vereceğin yol>"]');
      if (p.trade) out.push('      TAKAS: ' + titleOf(p.tradeWith.by) + ' de senden ' + (p.tradeWith.paths.join(', ') || '—') + ' istiyor. İkiniz de kabul ederseniz ikiniz de kazanırsınız — beklemek iki tarafa da kaybettirir.');
      if (p.ring) out.push('      HALKA: ' + p.ring.join(' → ') + ' → ' + p.ring[0] + '. Kural: halkada yolu EN UZUN SÜREDİR tutan kalır; talebin daha yeniyse bekleme, kendi payına düşen dosyalara geç.');
    }
  }
  if (outgoing.length) {
    out.push('');
    out.push('SENİN BEKLEYEN ÖNERİLERİN (' + outgoing.length + ') — yanıt gelmedikçe BEKLEME, kendi işine devam et:');
    for (const p of outgoing) {
      out.push('  · ' + titleOf(p.to) + ' → ' + (p.paths.join(', ') || '—') + ' (' + askText(p.ask) + ', ' + relLeft(p.until, now) + ')'
        + (p.trade ? ' · TAKAS fırsatı: karşı taraf da senden yol istiyor' : '')
        + (p.ring ? ' · HALKA: ' + p.ring.join(' → ') + ' → ' + p.ring[0] + ' (en eski talep kalır)' : ''));
    }
  }
  if (dead.length) {
    out.push('');
    out.push('YANITSIZ DÜŞEN ÖNERİLERİN (' + dead.length + ') — cevap gelmedi, bu yolları BEKLEME:');
    for (const p of dead) {
      out.push('  · ' + titleOf(p.to) + ' → ' + (p.paths.join(', ') || '—') + ' (' + askText(p.ask) + ', ' + relTime(p.at, now) + ' soruldu)'
        + ' — yanıt gelmedi. Hâlâ istiyorsan YENİDEN öner (`collab action:"propose"`); vazgeçtiysen bir şey yapma, kayıt kendiliğinden düşer.');
    }
  }
  return out;
}

function boardText(board, meId) {
  const now = nowMs();
  const rows = [];
  for (const a of board.agents) {
    const who = '«' + a.title + '»';
    const kindTr = a.kind === 'subagent' ? 'alt ajan' : 'sohbet';
    const mine = a.id === meId ? ' (sen)' : '';
    const state = a.live
      ? (a.status === 'idle' ? 'canlı · boşta' : 'canlı · çalışıyor')
      : relTime(a.at, now) + ' görüldü (artık koşmuyor)';
    const claims = a.claims.length
      ? a.claims.map((c) => c.path + ' (' + (c.kind === 'read' ? 'okuma' : c.kind === 'build' ? 'derleme' : 'düzenleme') + (c.expired ? ', süresi geçti' : ', ' + relTime(c.at, now)) + ')').join(' · ')
      : 'talep yok';
    rows.push(`  ${a.live ? '●' : '○'} ${who}${mine} — ${kindTr}${a.mode ? ' · ' + a.mode : ''} · ${state}${a.live ? ' (id: ' + a.id + ')' : ''}`);
    rows.push(`      ${claims}${a.claims.length && a.claims[0].intent ? ' — ' + a.claims[0].intent : ''}`);
    const props = (a.props || []).filter((p) => p.state === 'pending' && !p.expired);
    if (props.length) {
      rows.push('      öneriler: ' + props.map((p) => (a.id === meId ? p.to : p.from) + ' için ' + p.paths.join(', ') + ' (' + p.ask + ')').join(' · '));
    }
  }
  const head = board.agents.length
    ? `Bu çalışma alanında ${board.agents.length} ajan kayıtlı. Canlı tutulan yollara yazmadan önce \`collab action:"claim"\` ile kendi talebini al; yol başkasının elindeyse talep çakışır — o zaman \`collab action:"propose"\` ile ANLAŞ (kabul, yolu o anda bırakır).`
    : 'Bu çalışma alanında kayıtlı ajan yok — tek başına çalışıyorsun.';
  return [head, ...rows, ...negotiationLines(board, meId)].join('\n');
}

function conflictText(blocked, meId) {
  const now = nowMs();
  const lines = ['YAZILMADI — başka bir CANLI ajan bu yolu tutuyor:'];
  for (const b of blocked) {
    lines.push(`  ${b.path} ← «${b.by.title}» (${b.kind === 'build' ? 'derleme' : 'düzenleme'}, ${relTime(b.at, now)}${b.intent ? ': ' + b.intent : ''})`);
  }
  lines.push('', 'Ne yapabilirsin:');
  lines.push('  1) Başka dosyalarda çalış (iş bölümü yap) — en hızlı yol.');
  const first = blocked[0] || null;
  const id = first && first.by ? first.by.id : '<id>';
  const p = first ? first.path : '<yol>';
  lines.push(`  2) ANLAŞMA öner: \`collab action:"propose" to:"${id}" paths:["${p}"] intent:"<neden gerek>"\` — karşı taraf \`respond verdict:"accept"\` derse yol ANINDA sana bırakılır (yanıt bir söz değil eylemdir).`);
  lines.push('  3) Karşı taraf bitti/bıraktıysa `collab action:"claim"` ile yeniden al; anlaşma sağlandıysa `force:true` ile devralabilirsin.');
  lines.push('Aynı çağrıyı olduğu gibi YİNELEME; engellenen yolu yazmadan devam et.');
  return lines.join('\n');
}

function warningText(warnings) {
  const now = nowMs();
  const rows = warnings.slice(0, 6).map((w) => `${w.path} ← «${w.by.title}» (${w.kind === 'read' ? 'okuma' : w.kind}, ${relTime(w.at, now)}${w.live ? ', canlı' : ', artık koşmuyor'})`);
  return 'Not (koordinasyon): ' + rows.join(' · ')
    + '. Kayıt senin adına devralındı; yazmadan önce dosyayı yeniden oku (bağlam bayat olabilir).';
}

// noteText — koşu içinde modele düşen AJAN MESAJI notu. Müzakere mesajları
// (öneri/yanıt) ayrı yazılır: bunların cevabı serbest metin değil, KİMLİĞE
// BAĞLI bir eylemdir — doğru çağrı hazır verilir ki model kimlik uydurmasın.
function noteText(msg) {
  const kindTr = msg.kind === 'propose' ? 'ANLAŞMA ÖNERİSİ' : msg.kind === 'accept' ? 'KABUL'
    : msg.kind === 'decline' ? 'RET' : msg.kind === 'counter' ? 'KARŞI TEKLİF' : msg.kind === 'retract' ? 'GERİ ÇEKME'
      : msg.kind === 'request' ? 'istek' : msg.kind === 'release' ? 'bırakma isteği'
        : msg.kind === 'announce' ? 'talep duyurusu' : msg.kind === 'handoff' ? 'devir' : msg.kind === 'takeover' ? 'devralma' : 'bilgi';
  const lines = [`[Ajan mesajı · ${kindTr}] «${msg.from.title}»`, '  ' + msg.text, ''];
  if (msg.kind === 'propose') {
    lines.push(`Yanıt: \`collab action:"respond" id:"${msg.id}" verdict:"accept"|"decline"|"counter"\`.`);
    lines.push('Kabul edersen istediği yollar ANINDA bırakılır (karşı taraf orada çalışmaya başlayabilir); işin sürüyorsa `decline` + kısa gerekçe ver — yanıtsız bırakmak karşı ajanı bekletir.');
  } else if (msg.kind === 'accept') {
    // "Kabul edildi" tek başına yeterli bilgi değil: yol BIRAKILDI mı? Notun
    // söylediği şey ajanın bir sonraki hamlesini belirler (yaz / oku / yeniden
    // talep et), o yüzden üç durum ayrı yazılır.
    if (msg.granted && msg.granted.length) {
      lines.push('Anlaşma UYGULANDI: bırakılan yollar senin adına talep edildi.');
      lines.push('Dosyayı YENİDEN OKU (bağlamın bayat olabilir), sonra yaz — yazma kapısı artık açık.');
    } else if (msg.ask === 'share') {
      lines.push('Paylaşım kabul edildi: yol SAHİBİNDE KALDI — okuyabilirsin, yazamazsın. Yazman gerekiyorsa bırakmasını iste (`collab action:"propose"`).');
    } else {
      lines.push('Kabul edildi ama karşı taraf bu yolları ARTIK TUTMUYORDU — bırakılacak bir şey yoktu.');
      lines.push('Yolun boş olduğunu varsayma: önce `collab action:"claim"` ile al; başkası tutuyorsa yeni bir öneri kur.');
    }
  } else if (msg.kind === 'retract') {
    lines.push('Öneri GERİ ÇEKİLDİ: yolu BIRAKMA, yanıt yazman gerekmiyor — artık kimse o yolu istemiyor.');
    lines.push('Bekleyen yanıt çağrısını yok say; kendi işine devam et.');
  } else if (msg.kind === 'counter' || msg.kind === 'decline') {
    lines.push('Yanıtı bekleyip durma: elindeki diğer işlere devam et.');
  } else {
    lines.push('Gerekiyorsa `collab action:"message"` ile yanıtla; elindeki işi bırakma. Bir yol istendi ise ve gerçekten bittiysen `collab action:"release"` ile bırak.');
  }
  return lines.join('\n');
}

// startNote — koşu başında, başka canlı ajan VARSA ya da yanıt bekleyen bir
// öneri varsa modele verilen açılış notu. Hiçbiri yoksa boş döner: tek başına
// çalışan koşunun bağlamı şişmez.
function startNote(board, meId) {
  const others = board.agents.filter((a) => a.id !== meId && a.live);
  const pend = [];
  // Cevapsız düşen KENDİ önerileri: taze koşu, önceki turda sorduğu ve yanıt
  // alamadığı anlaşmayı hatırlamalı — yoksa aynı yolu ya sonsuz kez ister ya da
  // "hâlâ bekliyor" sanıp o dosyaya hiç dokunmaz.
  const gone = [];
  for (const a of board.agents) {
    for (const p of (a.props || [])) {
      if (a.id === meId && meId && (p.state === 'expired' || (p.state === 'pending' && p.expired))) gone.push(p);
      else if (a.id !== meId && meId && String(p.to) === String(meId) && p.state === 'pending' && !p.expired) pend.push(p);
    }
  }
  if (!others.length && !pend.length && !gone.length) return '';
  const lines = [];
  if (others.length) {
    lines.push(`[Koordinasyon] Bu çalışma alanında senden başka ${others.length} ajan çalışıyor:`);
    for (const a of others) {
      const claims = a.claims.filter((c) => !c.expired).map((c) => c.path + (c.kind === 'read' ? ' (okuma)' : ' (düzenleme)')).join(', ');
      lines.push(`  · «${a.title}» (${a.kind === 'subagent' ? 'alt ajan' : 'sohbet'}${a.mode ? ', ' + a.mode : ''})${claims ? ' — tuttuğu yollar: ' + claims : ' — henüz yol tutmuyor'}`);
    }
    lines.push('', 'Değiştireceğin yolları önce `collab action:"claim"` ile talep et (tek satır gerekçe yaz); bitirdiğinde `collab action:"release"` ile bırak. Başka ajanın tuttuğu yola yazma GİRİŞİMİ reddedilir — o zaman `collab action:"propose"` ile ANLAŞ: kabul eden taraf yolu o anda bırakır, söz vermek yetmez.');
  }
  if (pend.length) {
    lines.push('', `SANA YANIT BEKLENEN ${pend.length} anlaşma önerisi var (id: ${pend.map((p) => p.id).join(', ')}): \`collab action:"respond" id:"<id>" verdict:"accept"|"decline"|"counter"\` ile yanıtla.`);
  }
  if (gone.length) {
    lines.push('', `YANITSIZ DÜŞEN ${gone.length} önerin var (id: ${gone.map((p) => p.id).join(', ')}) — cevap gelmedi, bu yolları BEKLEME. Hâlâ gerekiyorsa \`collab action:"propose"\` ile yeniden kur; vazgeçtiysen bir şey yapma.`);
  }
  return lines.join('\n');
}

module.exports = {
  createCollab,
  boardText,
  conflictText,
  warningText,
  noteText,
  startNote,
  overlaps,
  norm,
  safeId,
  commandWrites,
  askText,
  INSTANCE,
  ALIVE_MS,
  CLAIM_TTL_MS,
  WRITE_TTL_MS,
  PRUNE_MS,
  PROP_TTL_MS,
  ASKS,
  VERDICTS,
  AGENTS_SUBDIR: DIR.join('/'),
};
;
