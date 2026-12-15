'use strict';
// Kalıcı masaüstü günlüğü — oturumla kaybolan arayüz günlüklerini (egress,
// köprü çıktısı, token hasadı/swap, ana süreç hataları) diske yazar.
//
// Neden: sahadaki arızalar ("varsayılan token DB güncellenemedi: EPERM …",
// bozuk tokens.sqlite, sessiz swap hatası) yalnızca arayüzdeki geçici günlük
// panelinde görünüyordu; uygulama kapanınca kanıt kayboluyordu. Bu modül
// olayları `userData/remona-desktop/logs/desktop-<gün>.log` dosyasına ekler;
// dosya boyut sınırını aşınca parçalar, eski dosyaları temizler.
//
// Electron'a bağımlı değildir; IO enjekte edilebilir.

const fs = require('fs');
const path = require('path');
// Sır redaksiyonu TEK modülden gelir (providers/redact.js): günlük ile redakte
// destek paketi aynı kuralları uygular. Burada ikinci bir desen listesi YOK.
const { redactText } = require('./providers/redact');

function defaultStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}

function dayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// sanitizeText — günlüğe yazılan HER metin buradan geçer. Sadece \n katlamak
// yetmiyordu: model/ayar adlarından gelen çıplak \r (kaydın üstünü yazar),
// ESC[2J (terminali temizler) ve diğer C0 kontroller geçiyordu — günlük
// dosyasını açan birisi sahte satır görebiliyor.
//
// B08: satır diske inmeden ÖNCE sır redaksiyonundan geçer. Sıra bilinçlidir:
// önce kontrol karakterleri/\n katlanır (desenler tek satırda güvenle koşsun),
// sonra `sk-…`, `Bearer …`, `enc:v1:…` ve `apiKey/token/secret/password`
// alanları maskelenir.
function sanitizeText(v) {
  const clean = String(v == null ? '' : v)
    .replace(/\r?\n/g, ' ⏎ ')
    .replace(/[\x00-\x1f\x7f]/g, (c) => (c === '\t' ? ' ' : ''))
    .replace(/\s+/g, ' ')
    .trim();
  return redactText(clean);
}

function createLogger({ dir, maxBytes = 4 * 1024 * 1024, keepFiles = 10, io = fs, now = () => new Date() } = {}) {
  // Geçici bir yazma hatası (disk dolu/kilitli — antivirüsün dosyayı bir an
  // tutması tipik) günlüğü 30 sn boyunca TAMAMEN susturuyordu; o an
  // kaydedilmesi gereken arıza kanıtı da kayboluyordu. Kısa bir aralık ve
  // ardışık hataları sayan bir sayaç kullanıyoruz.
  const RETRY_AFTER_MS = 2000;
  let brokenUntil = 0;
  let consecutiveFailures = 0;
  // Yazılacak dosya önbelleği: her satır için readdirSync + N×statSync
  // yapılıyordu (ana süreçte 3+ senkron syscall). Boyut sınırına yaklaşmadıkça
  // seçimi yeniden yapmıyoruz.
  let cachedFile = null;
  let cachedBytes = 0;
  const isBroken = () => Date.now() < brokenUntil;

  function ensureDir() {
    try { io.mkdirSync(dir, { recursive: true }); cachedFile = null; } catch { brokenUntil = Date.now() + RETRY_AFTER_MS; }
  }

  function filesFor(day) {
    try {
      return io.readdirSync(dir)
        .filter((f) => f.startsWith(`desktop-${day}`) && f.endsWith('.log'))
        .sort();
    } catch { return []; }
  }

  // Aynı gün içinde boyut sınırı aşılırsa desktop-<gün>.<n>.log'a geç.
  // En yeni parça mtime ile bulunur: sözlük sırası yanıltıcıdır
  // ("…​.10.log" < "….2.log"), yanlış dosyaya eklemek parçayı sınırsız büyütür.
  function pickFile(day) {
    const base = path.join(dir, `desktop-${day}.log`);
    const parts = filesFor(day);
    if (!parts.length) return base;
    let newest = null;
    let newestMs = -1;
    for (const f of parts) {
      const p = path.join(dir, f);
      let ms = 0;
      try { ms = io.statSync(p).mtimeMs; } catch { ms = 0; }
      if (ms > newestMs) { newestMs = ms; newest = p; }
    }
    if (newest) {
      let size = 0;
      try { size = io.statSync(newest).size; } catch { /* yoksay */ }
      if (size < maxBytes) return newest;
    }
    // Yeni parça adı: mevcut en büyük sayısal ek + 1 (ad çakışması olmaz).
    let maxN = 0;
    for (const f of parts) {
      const m = /\.(\d+)\.log$/.exec(f);
      if (m) maxN = Math.max(maxN, Number(m[1]));
    }
    return path.join(dir, `desktop-${day}.${maxN + 1}.log`);
  }

  // prune — eski parçaları siler. Sıralama İSME GÖRE yapılıyordu:
  // "desktop-2026-10-08.10.log" < "desktop-2026-10-08.2.log" olduğu için EN
  // YENİ dosya önce düşüp siliniyordu. mtime'a göre sıralıyoruz.
  function prune() {
    try {
      const all = io.readdirSync(dir)
        .filter((f) => /^desktop-\d{4}-\d{2}-\d{2}(\.\d+)?\.log$/.test(f));
      if (all.length <= keepFiles) return;
      const scored = all.map((f) => {
        let ms = 0;
        try { ms = io.statSync(path.join(dir, f)).mtimeMs; } catch { ms = 0; }
        return { f, ms };
      });
      scored.sort((a, b) => a.ms - b.ms);
      for (const old of scored.slice(0, scored.length - keepFiles)) {
        try { io.rmSync(path.join(dir, old.f), { force: true }); } catch { /* yoksay */ }
      }
    } catch { /* yoksay */ }
  }

  function line(scope, msg) {
    if (isBroken()) return;
    const d = now();
    const text = sanitizeText(msg);
    if (!text) return;
    ensureDir();
    if (isBroken()) return;
    const day = dayKey(d);
    let file = cachedFile;
    if (!file || !file.startsWith(path.join(dir, `desktop-${day}`))) {
      file = pickFile(day);
      try { cachedBytes = io.statSync(file).size; } catch { cachedBytes = 0; }
      cachedFile = file;
    }
    try {
      const n = io.appendFileSync(file, `${defaultStamp(d)} [${sanitizeText(scope)}] ${text}\n`, 'utf8');
      cachedBytes += typeof n === 'number' ? n : text.length;
      consecutiveFailures = 0;
    } catch {
      // Disk dolu/kilitli: kısa süre sonra yeniden dene. Aralık uzadıkça
      // iki katına çıkar (en fazla 30 sn) — sürekli hâlde her satır için
      // syscall denemek de pahalı.
      consecutiveFailures++;
      const backoff = Math.min(30000, RETRY_AFTER_MS * Math.pow(2, Math.min(5, consecutiveFailures - 1)));
      brokenUntil = Date.now() + backoff;
      cachedFile = null;
      return;
    }
    // Yeni parça açıldıysa temizlik yap; her satırda readdirSync çalıştırmıyoruz.
    if (cachedBytes >= maxBytes) {
      cachedFile = null;
      prune();
    }
  }

  return { line, dir, filesFor, prune, isBroken, sanitizeText };
}

module.exports = { createLogger, dayKey, defaultStamp, sanitizeText };
