// reMona — mesaj bazlı checkpoint katmanı (ANA SÜREÇ, saf katman).
//
// NEDEN: `providers/revert.js` TUR bazlı çalışır — koşu biter, anlık görüntü
// yazılır. İki boşluk kalıyor:
//
//  1) Kullanıcı "şu mesaja geri dön" demek istiyor, "şu tura" değil. Bir turda
//     birden çok mesaj/araç çağrısı olabilir.
//  2) Kabuk (`bash`) komutlarının dokunduğu dosyalar araç kaydında görünmez:
//     `node build.js` üretilen dosyaları değiştirir, araç bunu "düzenleme"
//     olarak saymaz → geri alma o dosyaları eski hâline döndürmez.
//
// Bu modül üç saf kararı verir:
//   · hangi mesajlardan sonra "buraya dön" noktası var,
//   · geri dönüldüğünde sonraki mesajlar SİLİNMEZ (yanlışlıkla tarih kaybı
//     olmasın) — "geçersiz" işaretlenir,
//   · anlık görüntüye hangi dosyalar girer (araç kaydı + git'in gördüğü
//     değişiklikler, LRU ile sınırlı).
//
// Dosya/ağ/Electron yok: karar saftır, kalıcılığı çağıran yapar.

'use strict';

// Bir anlık görüntüde taşınacak en fazla dosya (git çıktısı büyük olabilir).
const LRU_LIMIT = 50;
// Git çıktısı tavanı: tek bir checkpoint yüzünden binlerce yol işlenmesin.
const GIT_MAX_PATHS = 500;

// ── mesaj kimliği ───────────────────────────────────────────────────────────

// messageId — kararlı, sıra bağımsız kimlik. İndeks kayarsa (mesaj eklendi)
// eski checkpoint yanlış mesaja bağlanmasın diye `at` de kimliğe girer.
function messageId(index, at) {
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0) return '';
  const t = Number(at);
  return 'm' + i + (Number.isFinite(t) && t > 0 ? '@' + Math.floor(t) : '');
}

// ── geri alma planı ─────────────────────────────────────────────────────────

// planRestore — hedef mesaja dönüş planı.
//
// Kural: hedef ve SONRASI geçersiz işaretlenir (hedef mesajın kendisi de:
// "buraya dön" o mesajın cevabını geri alır, kullanıcı sorusu kalır). Kayıtlar
// SİLİNMEZ; `meta.invalid = true` + gerekçe yazılır, kullanıcı isterse temizler.
//
// Girdi: { messages, targetIndex }
// Döner: { ok, targetIndex, invalidated:[indices], reason }
function planRestore(input) {
  const src = input && typeof input === 'object' ? input : {};
  const messages = Array.isArray(src.messages) ? src.messages : [];
  const target = Number(src.targetIndex);

  if (!messages.length) return { ok: false, targetIndex: -1, invalidated: [], reason: 'mesaj yok' };
  if (!Number.isInteger(target) || target < 0 || target >= messages.length) {
    return { ok: false, targetIndex: -1, invalidated: [], reason: 'hedef mesaj aralık dışında' };
  }
  // Kullanıcı mesajına dönmek anlamlıdır; asistan yanıtına dönmek de (o
  // yanıtın ürettiği değişiklikler geri alınır). Sistem mesajı hedef olamaz.
  const m = messages[target];
  if (m && m.role === 'system') {
    return { ok: false, targetIndex: -1, invalidated: [], reason: 'sistem mesajı hedef olamaz' };
  }

  const invalidated = [];
  for (let i = target; i < messages.length; i++) invalidated.push(i);
  return { ok: true, targetIndex: target, invalidated, reason: 'hedef ve sonrası geçersiz' };
}

// applyInvalidation — planı mesajlara uygular (YENİ dizi, yerinde değişmez).
// Zaten geçersiz olan mesajın gerekçesi korunur (ikinci kez damgalanmaz).
function applyInvalidation(messages, invalidated, at) {
  const list = Array.isArray(messages) ? messages : [];
  const mark = new Set(Array.isArray(invalidated) ? invalidated : []);
  const stamp = Number.isFinite(Number(at)) && Number(at) > 0 ? Number(at) : Date.now();
  return list.map((m, i) => {
    if (!mark.has(i) || !m || typeof m !== 'object') return m;
    if (m.meta && m.meta.invalid) return m;
    return { ...m, meta: { ...(m.meta || {}), invalid: true, invalidAt: stamp } };
  });
}

// clearInvalidation — kullanıcı "geçersizleri temizle" dediğinde işaretleri
// kaldırır (kayıt SİLİNMEZ; silme ayrı ve açık bir işlemdir).
function clearInvalidation(messages) {
  const list = Array.isArray(messages) ? messages : [];
  return list.map((m) => {
    if (!m || typeof m !== 'object' || !m.meta || !m.meta.invalid) return m;
    const meta = { ...m.meta };
    delete meta.invalid;
    delete meta.invalidAt;
    return { ...m, meta };
  });
}

// validTail — geçersiz işaretlileri dışarıda bırakan "aktif" konuşma.
// Bağlam/özet hesabı bunu kullanır: geçersiz mesajlar modele gitmez ama
// kullanıcı arayüzünde kalır (tarih kaybı yok).
function validTail(messages) {
  const list = Array.isArray(messages) ? messages : [];
  return list.filter((m) => !(m && m.meta && m.meta.invalid));
}

// invalidCount — UI rozeti.
function invalidCount(messages) {
  const list = Array.isArray(messages) ? messages : [];
  return list.reduce((n, m) => n + (m && m.meta && m.meta.invalid ? 1 : 0), 0);
}

// ── git kabuğu: dokunulan dosyalar ──────────────────────────────────────────

// parsePorcelain — `git status --porcelain` çıktısını yol listesine çevirir.
// Biçim: 2 karakter durum + boşluk + yol; yeniden adlandırmada "eski -> yeni".
// Tırnaklı (boşluk/unicode) yollar çözülür. GIT_MAX_PATHS ile sınırlanır.
function parsePorcelain(text) {
  const out = [];
  const s = String(text == null ? '' : text);
  for (const raw of s.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.length < 4) continue;
    let body = line.slice(3);
    if (!body) continue;
    // Yeniden adlandırma/kopyalama: "eski -> yeni" → YENİ yolu esas al.
    const arrow = body.lastIndexOf(' -> ');
    if (arrow > 0) body = body.slice(arrow + 4);
    // Çekirdek git, sıra dışı adları çift tırnak içine alır ve kaçışlar.
    if (body.length > 1 && body[0] === '"' && body[body.length - 1] === '"') {
      body = body.slice(1, -1)
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\')
        .replace(/\\t/g, '\t')
        .replace(/\\n/g, '\n');
    }
    const p = body.trim();
    if (!p) continue;
    out.push(p.replace(/\\/g, '/'));
    if (out.length >= GIT_MAX_PATHS) break;
  }
  return out;
}

// normPath — karşılaştırma anahtarı: eğik çizgi, baştaki "./" atılır.
function normPath(p) {
  let s = String(p == null ? '' : p).replace(/\\/g, '/').trim();
  while (s.startsWith('./')) s = s.slice(2);
  return s;
}

// collectCheckpointFiles — anlık görüntüye girecek yollar.
//
// Girdi: { toolFiles (araç kaydı), gitFiles (git'in gördükleri), isSensitive
//         (yol → boolean), current (LRU: en yeni başta), limit }
// Döner: { files: [yollar], added: [git'ten gelen ekler], skipped: [hassas] }
//
// Sıra: ÖNCE araç kaydı (kullanıcının gördüğü düzenlemeler), SONRA git'in
// ekstra buldukları (kabuk yan etkileri). Hassas yollar hiçbiri girmez —
// anlık görüntü diskte durur, orada parola bulunmamalı.
function collectCheckpointFiles(input) {
  const src = input && typeof input === 'object' ? input : {};
  const limit = Number.isFinite(Number(src.limit)) && Number(src.limit) > 0
    ? Math.floor(Number(src.limit))
    : LRU_LIMIT;
  const isSensitive = typeof src.isSensitive === 'function' ? src.isSensitive : () => false;

  const files = [];
  const seen = new Set();
  const skipped = [];
  const added = [];

  const push = (raw, fromGit) => {
    const p = normPath(raw);
    if (!p) return;
    if (seen.has(p)) return;
    if (isSensitive(p)) { skipped.push(p); return; }
    if (files.length >= limit) return;
    seen.add(p);
    files.push(p);
    if (fromGit) added.push(p);
  };

  for (const p of src.toolFiles || []) push(p, false);
  for (const p of src.gitFiles || []) push(p, true);

  return { files, added, skipped };
}

// ── dosya LRU ───────────────────────────────────────────────────────────────

// touchLru — listeye dokunulan yolları ekler, en yeni başa gelir, tekrarlar
// atılır, uzunluk `limit` ile sınırlanır. Girdi listesi DEĞİŞMEZ.
function touchLru(list, paths, limit) {
  const cap = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : LRU_LIMIT;
  const out = [];
  const seen = new Set();
  const add = (raw) => {
    const p = normPath(raw);
    if (!p || seen.has(p) || out.length >= cap) return;
    seen.add(p);
    out.push(p);
  };
  // Yeni dokunulanlar önce (en yeni başta), sonra eski liste sırası.
  for (const p of paths || []) add(p);
  for (const p of Array.isArray(list) ? list : []) add(p);
  return out;
}

// recentFiles — LRU'nun ilk `n` girdisi (UI: "son dosyalar").
function recentFiles(list, n) {
  const cap = Number.isFinite(Number(n)) && Number(n) > 0 ? Math.floor(Number(n)) : 10;
  return (Array.isArray(list) ? list : []).slice(0, cap);
}

// ── checkpoint noktası ──────────────────────────────────────────────────────

// shouldCheckpoint — bir mesajdan sonra nokta konmalı mı?
// Yalnız DİSKİ DEĞİŞTİREN bir tur anlamlıdır: salt sohbet checkpoint'i
// gereksiz dosya üretir.
function shouldCheckpoint(summary) {
  const s = summary && typeof summary === 'object' ? summary : {};
  const wrote = Number(s.filesWritten) || 0;
  const shell = Number(s.shellCommands) || 0;
  const errors = Number(s.errors) || 0;
  if (wrote > 0) return { yes: true, reason: 'dosya yazıldı' };
  // Kabuk komutu yan etki bırakmış olabilir: git varsa nokta konur.
  if (shell > 0 && s.gitAvailable !== false) return { yes: true, reason: 'kabuk komutu (git kapsamı)' };
  if (shell > 0) return { yes: false, reason: 'kabuk var, git yok — kapsam belirsiz' };
  if (errors > 0) return { yes: false, reason: 'yalnız hata' };
  return { yes: false, reason: 'diski değiştiren işlem yok' };
}

// label — checkpoint düğümünün UI etiketi (mesajın ilk satırından kısa özet).
function label(text, max) {
  const cap = Number.isFinite(Number(max)) && Number(max) > 0 ? Math.floor(Number(max)) : 60;
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!s) return 'checkpoint';
  return s.length <= cap ? s : s.slice(0, cap - 1) + '…';
}

module.exports = {
  LRU_LIMIT,
  GIT_MAX_PATHS,
  messageId,
  planRestore,
  applyInvalidation,
  clearInvalidation,
  validTail,
  invalidCount,
  parsePorcelain,
  normPath,
  collectCheckpointFiles,
  touchLru,
  recentFiles,
  shouldCheckpoint,
  label,
};
