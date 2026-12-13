// reMona — "süreç takibi": terminalde çalışan bir uygulamayı arka planda izleme.
//
// Neden: kullanıcı terminalde `npm run dev` gibi uzun ömürlü bir komut
// başlatır ve unutur. O uygulamanın konsoluna bir hata düşer, port çakışması
// olur, testler kırılır — ama sohbet bunu bilmez, çünkü sohbet yalnız kendi
// turundaki araç çıktılarını görür. Kullanıcının istediği davranış: süreç
// arka planda takip edilsin, terminalde bir şey olduğunda sohbet KENDILIĞINDEN
// tekrar başlasın ve olayı bağlamına alıp durumu değerlendirsin.
//
// Bu dosya SAF MANTIKtır: desen eşleştirme, olay çıkarma, tetikleme kararı ve
// modele verilecek blok. Gerçek süreç döngüsü (spawn/tail) main sürecinde
// yaşar (bkz. main.js → registerProcWatch) ve buradaki fonksiyonları kullanır.
// DOM/Electron bağımlılığı yok; bu yüzden tools/procwatch-check.mjs ile
// doğrudan test edilir.
//
// ── Tasarım kararları ────────────────────────────────────────────────────────
//  1. "Bir şey oldu" = çıktı metni eşleşmesi VEYA sürecin beklenmedik bitişi.
//     Sessiz çalışan bir sunucu (200 ms'de bir "listening" yazmaz) boş yere
//     sohbet uyandırmaz; yalnız gerçekten konuşan çıktı uyandırır.
//  2. Tekrarları bastırır: aynı hata saniyede 50 kez tekrarlanırsa sohbet 50 kez
//     uyanmaz. Bir olayın tekrar sayısı ve "sakinleşme" (cooldown) süresi tutulur.
//  3. Olay kuyruğu sınırlıdır; renderer'a yalnız en yeni ve özetlenmiş olaylar
//     gider (ham gürültü modele girmez).
//  4. Her izlenen süreç bir sohbete bağlıdır. Olay o sohbetin bağlamına
//     düşer → tur yeniden başlatıldığında model önceki işi ve YENİ olayı görür.

(function (root) {
  'use strict';

  const DEFAULT_INTERVAL_MS = 1500;   // süreci yoklama aralığı
  const DEFAULT_TAIL_CHARS = 8000;    // sürecin tutulan son çıktı boyutu
  const DEFAULT_COOLDOWN_MS = 20000;  // aynı sohbet için yeniden tetikleme arası
  const DEFAULT_REPEAT_LIMIT = 3;     // aynı desenin tekrar sayma sınırı
  const SNIPPET_CHARS = 1200;         // modele giden tek olay önizlemesi
  const MAX_QUEUE = 50;               // sohbet başına bekleyen olay sayısı

  // Varsayılan tetikleyiciler. Kullanıcı Ayarlar'dan değiştirebilir; liste
  // BİLEREK dar tutulur çünkü sohbeti uyandırmak pahalıdır (her uyanış bir
  // model turudur). Kurumsal/bulut tabanlı çıktıların tipik hata kalıpları.
  const DEFAULT_PATTERNS = [
    { id: 'fatal', re: '(^|\\n)\\s*(fatal error|panic:|uncaught exception|segmentation fault)', level: 'error' },
    { id: 'traceback', re: '(^|\\n)\\s*(traceback \\(most recent call last\\)|\\[error\\]|error:)', level: 'error' },
    // TipScript/derleyici hataları "error TS2322:" biçimindedir; nokta veya
    // iki nokta gelmeden de yakalanmalı, yoksa derleme kırıkken sohbet uyanmaz.
    { id: 'compile', re: '\\berror\\s+(TS\\d+|E\\d{3,}|cannot find|failed to compile)\\b', level: 'error' },
    { id: 'exited-nonzero', re: '\\b(exit code [1-9]\\d*|exited with (code|status) [1-9]\\d*|command failed with exit code [1-9]\\d*)', level: 'error' },
    { id: 'port', re: '(eaddrinuse|address already in use|port .* (already )?in use|bind .* failed)', level: 'error' },
    { id: 'oom', re: '(out of memory|heap out of memory|ENOMEM|memory limit)', level: 'error' },
    { id: 'failed', re: '\\b(build failed|compilation failed|compilation error|tests? failed)\\b', level: 'error' },
    { id: 'stacktrace-warn', re: '(^|\\n)\\s*warning:.*(deprecat|future)', level: 'warn' },
  ];

  function compile(patterns) {
    const list = Array.isArray(patterns) && patterns.length ? patterns : DEFAULT_PATTERNS;
    const out = [];
    for (const p of list) {
      const src = p && typeof p === 'object' ? p.re : p;
      if (!src) continue;
      try {
        out.push({
          // Kimlik 1'den başlar: liste sırası okunur olsun diye "p0" değil
          // "p1" verilir (olay kayıtlarında "p1" ilk kural demek).
          id: (p && p.id) || 'p' + (out.length + 1),
          re: new RegExp(src, 'i'),
          level: (p && p.level) === 'warn' ? 'warn' : 'error',
        });
      } catch { /* geçersiz desen — atlanır, izleme bozulmaz */ }
    }
    return out;
  }

  // match — çıktı metninde ilk eşleşen tetikleyiciyi döndürür (yoksa null).
  // Çıktının TAMAMINI taramak yerine kuyruğa yeni eklenen kısmı tarar: eski
  // hatayı her yoklamada yeniden yakalamak, olayı sürekli yeniden üretirdi.
  function match(chunk, compiled) {
    const text = String(chunk == null ? '' : chunk);
    if (!text) return null;
    for (const p of compiled) {
      const m = p.re.exec(text);
      if (m) {
        return { id: p.id, level: p.level, excerpt: excerpt(text, m.index) };
      }
    }
    return null;
  }

  // excerpt — eşleşmenin çevresindeki bağlamı ver: model "EADDRINUSE 3000"
  // görüp de "hangi port çakıştı, hangi komutta" diyebilsin diye satır
  // çevresinden birkaç satır alınır.
  function excerpt(text, index) {
    const t = String(text || '');
    if (index == null) index = 0;
    const from = Math.max(0, index - 200);
    const raw = t.slice(from, index + 400);
    return oneLine(raw, SNIPPET_CHARS);
  }

  function oneLine(s, max) {
    const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return t.length > max ? t.slice(0, max) + '…' : t;
  }

  // ── Olay kuyruğu (sohbet başına) ─────────────────────────────────────────
  //
  // Her izlenen süreç bir "izleyici" (watch) tutar. watch = { id, chatId,
  // command, patterns, queue, seen: Map, cooldownUntil, repeats: Map }.
  // Saf: gerçek süreç tutulmaz, yalnız metin eşleşmesi + sayaç mantığı.

  function createWatch(spec) {
    const s = spec || {};
    return {
      id: String(s.id || ''),
      chatId: String(s.chatId || ''),
      label: String(s.label || s.command || 'terminal'),
      command: String(s.command || ''),
      patterns: compile(s.patterns),
      // Son yutulan çıktı metni (önek karşılaştırması için). 'a' sonra
      // 'a b' geldiğinde yalnız ' b' taranır; 'hata 3' ve 'hata 4' aynı
      // uzunlukta olsalar bile ikisi de ayrı yeni çıktı sayılır.
      lastText: '',
      queue: [],                // modele gönderilecek tüketilmemiş olaylar
      repeats: new Map(),       // desen id → bu sohbette kaç kez üretildi
      cooldownUntil: 0,         // bu süre boyunca yeni olay üretilmez
      startedAt: s.startedAt || Date.now(),
      lastAt: Date.now(),
      // Dışarıdan (main) doldurulur: süreç PID/durumu.
      pid: s.pid || null,
      exitInfo: null,
    };
  }

  // feed — sürecin yeni çıktısını izleyiciye ver. Yeni eklenen kısmı tarar,
  // eşleşme varsa (cooldown + tekrar sınırlarına uygunsa) olay kuyruğa ekler.
  // DÖNDÜRDÜĞÜ: bu adımda üretilen olaylar dizisi (main bunu renderer'a yollar).
  function feed(watch, chunk, now) {
    const w = watch;
    if (!w) return [];
    const t = now || Date.now();
    const text = String(chunk == null ? '' : chunk);
    if (!text) return [];
    w.lastAt = t;

    // "Yeni çıktı"yı uzunlukla değil, metin ÖNEKİYLE ayırt ediyoruz. Uzunluk
    // yanıltıcıdır: parça akışında ikinci parça birinciden uzunsa ("a" sonra
    // "boom happened") `slice(readAt)` hatayı 'b'den başlatırdı.
    //
    // Tek güvenilir sinyal: gelen metin, son yutulan metnin BAŞTAN başlayan
    // uzantısı mı? Öyleyse aynı akış büyümüş demektir ve yalnız eklenen pay
    // taranır — eski hata yeniden üretilmez. Değilse bağımsız yeni bir parçadır
    // ve tamamı taranır. (Aynı metin tekrar gelirse eklenen pay boş olur:
    // yoklamanın aynı pencereyi yeniden taraması olay üretmez.)
    const last = w.lastText;
    const fresh = (last && text.startsWith(last)) ? text.slice(last.length) : text;
    w.lastText = text;

    if (!fresh.trim()) return [];

    const hit = match(fresh, w.patterns);
    if (!hit) return [];

    // Cooldown: kısa sürede arka arkaya uyanmayı engelle.
    if (t < w.cooldownUntil) return [];
    // Aynı desen çok kez tekrarlanmışsa sustur (gürültü tavanı).
    const count = (w.repeats.get(hit.id) || 0) + 1;
    w.repeats.set(hit.id, count);
    if (count > DEFAULT_REPEAT_LIMIT) return [];

    w.cooldownUntil = t + DEFAULT_COOLDOWN_MS;
    const ev = {
      watchId: w.id,
      chatId: w.chatId,
      label: w.label,
      command: w.command,
      kind: hit.id,
      level: hit.level,
      excerpt: hit.excerpt,
      repeat: count,
      ts: t,
    };
    w.queue.push(ev);
    if (w.queue.length > MAX_QUEUE) w.queue.shift(); // en eskiyi düşür
    return [ev];
  }

  // takeEvents — kuyruğu bir kez boşaltıp renderer'a/modele verecek olayları
  // döndürür. Tüketim anında alınır ki olay kaybolmasın.
  function takeEvents(watch) {
    const w = watch;
    if (!w || !w.queue.length) return [];
    const out = w.queue;
    w.queue = [];
    return out;
  }

  // ── Süreç sonlandı ───────────────────────────────────────────────────────
  //
  // Beklenmedik bitiş de bir "olay"dır: kullanıcı `npm test` çalıştırıp test
  // başarısız olduğunda süreç sıfır olmayla biter ve konsolda bazen hata
  // yazmaz. Bu yüzden sıfırdan FARKLI bitiş her zaman uyandırır (kod 0 hariç:
  // temiz biten bir derleme/iş normaldir). main bu fonksiyonu close olayında
  // çağırır.
  function onExit(watch, code, signal, now) {
    const w = watch;
    if (!w || w.exitInfo) return [];   // yalnız bir kez
    const t = now || Date.now();
    w.exitInfo = { code: code == null ? null : Number(code), signal: signal || null, ts: t };
    // Sinyalle biten süreç de hatadır (SIGSEGV/SIGKILL) — kod null olsa da
    // uyandırmalı. Yalnız KOD 0 temiz bitiş sayılır.
    const byCode = w.exitInfo.code != null && w.exitInfo.code !== 0;
    if (!byCode && !w.exitInfo.signal) return [];
    const ev = {
      watchId: w.id,
      chatId: w.chatId,
      label: w.label,
      command: w.command,
      kind: 'process-exit',
      level: 'error',
      excerpt: `süreç ${w.label} ${signal ? 'sinyal ile (' + signal + ') sonlandı' : 'hata koduyla sonlandı: ' + w.exitInfo.code}`,
      repeat: 1,
      ts: t,
    };
    w.queue.push(ev);
    if (w.queue.length > MAX_QUEUE) w.queue.shift();
    return [ev];
  }

  // ── Modele verilecek blok ────────────────────────────────────────────────

  // formatBlock — birden çok olayı tek bir "terminal izleme" notuna çevirir.
  // Modele ham gürültü değil, özetlenmiş bir durum raporu gider: ne oldu,
  // hangi komutta, hangi satırda. Böylece tur yeniden başladığında model
  // önce okur, gerekirse terminal aracını kullanır.
  function formatBlock(events, opts) {
    const o = opts || {};
    const list = Array.isArray(events) ? events : [];
    if (!list.length) return '';
    const lines = [o.heading || '[terminal izleme — arka plandaki süreçte olay (kullanıcı sormadı, sen karar ver):]'];
    for (const e of list) {
      const when = new Date(e.ts || Date.now()).toLocaleTimeString('tr-TR');
      const rep = e.repeat > 1 ? ` (${e.repeat}. tekrar)` : '';
      lines.push(`- [${when}] ${e.label}${rep}: ${oneLine(e.excerpt, SNIPPET_CHARS)}`);
    }
    return lines.join('\n');
  }

  // ── Renderer/main yardımcıları ───────────────────────────────────────────

  // sanitizePatterns — kullanıcının Ayarlar'dan girdiği ham desen listesini
  // derlenebilir hale getirir; geçersiz regex'ler atılır (çökme yok).
  function sanitizePatterns(list) {
    const out = [];
    for (const p of Array.isArray(list) ? list : []) {
      const src = typeof p === 'string' ? p : (p && p.re);
      if (!src || typeof src !== 'string') continue;
      try { new RegExp(src); out.push(src); } catch { /* bozuk desen yoksay */ }
    }
    return out;
  }

  const api = {
    DEFAULT_INTERVAL_MS, DEFAULT_TAIL_CHARS, DEFAULT_COOLDOWN_MS,
    DEFAULT_REPEAT_LIMIT, SNIPPET_CHARS, MAX_QUEUE, DEFAULT_PATTERNS,
    compile, match, excerpt, oneLine,
    createWatch, feed, takeEvents, onExit,
    formatBlock, sanitizePatterns,
  };
  if (root) root.RemonaProcWatch = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);
