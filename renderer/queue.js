// reMona — takip mesajı kuyruğu (efsane kuyruk).
//
// Kuyruk, koşu sürerken yazılan mesajların KAYBOLMAYACAĞI tek yerdir. Akış
// sürerken Enter mesajı önce koşunun içine iletmeyi dener (steer); iletilemezse
// kuyruğa alınır ve tur bitince gönderilir.
//
// NEDEN MODÜL: kuyruk eskiden app.js'in içinde yaşıyordu (state.queue +
// enqueueFollowUp + pumpQueue + renderQueueStrip). Kuyruk büyüdükçe o blok
// app.js'i şişirdi ve sohbet akışından bağımsız test edilemez oldu. Mantık
// burada toplanır; saf parçalar (kuyruk kaydı, sıralama, dondurma, özet
// metni) ağ/Electron gerektirmediği için tools/queue-check.mjs doğrudan
// yükleyip doğrular.
//
// ENJEKSİYON: app.js `window.RemonaQueue.init({...})` ile API'sini verir.
// init çağrılmazsa modül çalışmaz ama hiçbir yerde çökertmez (tüm çağrılar
// `window.RemonaQueue` varlığını denetler).
//
// VERİ MODELİ (sohbetin `queue` alanı — kalıcı, store'a yazılır):
//   [{ id, text, ts, pos, kind, priority, pause, note, due, tries }]
//   kind: 'user' (kullanıcının yazdığı) · 'proc' (terminal olayı)
//   priority: 'normal' · 'now' (sırayı atlar, tur bitince İNCEKR gönderilir)
//   pause: true → dondurulmuş (pump atlar, elle çözülene kadar bekler)
//   due: gönderim vakti (epoch ms). Vakti gelmemiş kayıt pump tarafından
//        dondurulmuş gibi atlanır — tur bitse bile bekler.
//   tries: kaç kez gönderilmeye çalışıldı (başarısız denemelerde artar)
//
// GÖNDERİM GEÇMİŞİ (sohbetin `queueSent` alanı — oturumluk, diske yazılmaz):
//   pump başarıyla gönderdiği kayıtların ring tamponu (SENT_MAX kadar). Şerit
//   "Gönderilenler" satırı bir kaydı kuyruğa GERİ koyar — kayıp olmasın.
//
// OTURUM: kuyruk oturumluk KALMAKTAN ÇIKTI — uygulama kapanınca bekleyen
// mesaj kaybolmuyor, açılışta geri gelir (kalıcılık persist ile gelir).
'use strict';

(() => {
  // Ajanlar arası mesajlaşma gibi asenkron durumları bozmamak için tüm
  // yeniden çizimler tek karede birleşir.
  let pendingRender = null;

  // Şeridin son çizilen hâlinin imzası. render() koşu sürerken HER karede
  // çağrılır (app.js: updateSendButton → renderQueueStrip). İçerik aynıysa
  // DOM'a DOKUNULMAZ: yeniden kurulum, basmanın (mousedown) düştüğü düğümü
  // bırakmadan (mouseup) önce siliyordu ve tarayıcı bas ile bırak aynı düğüme
  // düşmediğinde click ÜRETMEZ. Kullanıcı "tıklıyorum, olmuyor" der; satırlar
  // draggable olduğu için sürükle-bırak da hiç başlamaz.
  let stripSig = '';

  // lastRemoved — sohbet başına SON çıkarılan kayıt (masaüstü `restoreQueuedMessage`
  // karşılığı). Kayıt, çıktığı KONUMUN çapasını (`at`) taşır; "Geri al" onu
  // aynı yere oturtur. Bellekte tutulur, diske yazılmaz: uygulama kapanınca
  // zaten kuyruk kalıcıdır, yarım kalan bir geri alma yoktur.
  const lastRemoved = new Map();

  const Q_MAX_HARD = 50; // sohbet başına tavan (procwatch ile AYNI sınır)
  const Q_TEXT_MAX = 20000; // tek mesaj tavanı (özet/kuyruk satırı için)
  const SENT_MAX = 20; // gönderim geçmişinin tuttuğu kayıt sayısı (ring)

  const KIND_LABEL = { user: 'kuyrukta', now: 'öncelikli', proc: 'olay' };
  const PRIORITIES = ['normal', 'now'];
  // Zamanlama seçenekleri (dakika): şerit zamanlayıcı menüsünde çıkar. 0 =
  // "hemen" (due silinir). Kayıt seçilince due = Date.now() + dakika*60000.
  const DUE_OPTIONS = [1, 5, 15, 30, 60];

  // ── saf yardımcılar ─────────────────────────────────────────────────────
  // Bu bölüm Electron'a bağımlı DEĞİLDİR: check aracı doğrudan çağırır.

  // qid — kuyruk kaydının kimliği. crypto.randomUUID yoksa zaman + rastgele.
  function qid() {
    try {
      if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
        return globalThis.crypto.randomUUID();
      }
    } catch { /* yedek */ }
    return 'q' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  // qText — kuyruk kaydının okunur metni. Ham değeri dikine alır.
  function qText(rec) {
    if (!rec) return '';
    const t = typeof rec === 'string' ? rec : String(rec.text || '');
    return t.trim();
  }

  // normalize — çeşitli biçimlerden gelen kuyruk girdilerini TEK kayda indirger.
  // Eski biçim (ham dize ya da {text, ts}) ve yeni biçim ({text, kind, ...})
  // aynı şemaya oturtulur; bozuk kayıt düşer (null döner).
  function normalize(list, now) {
    const out = [];
    for (const raw of Array.isArray(list) ? list : []) {
      if (!raw) continue;
      const text = qText(raw);
      if (!text) continue;
      const kind = raw.kind === 'proc' ? 'proc' : (raw.priority === 'now' ? 'now' : 'user');
      const prio = raw.priority === 'now' ? 'now' : 'normal';
      out.push({
        id: String(raw.id || qid()),
        text: text.slice(0, Q_TEXT_MAX),
        ts: Number(raw.ts) || now || Date.now(),
        // pos: kullanıcının sıralama taşımayla verdiği açık konum. Yeni kayıtta
        // ts'a eşitlenir (eklenme sırası = konum), taşımayla yeniden yazılır.
        // order() pos'u ts'dan ÖNCE kullanır: elle taşınan sıra, ts'e yeniden
        // sıralama yapıldığında ezilmez.
        pos: Number.isFinite(raw.pos) ? Number(raw.pos) : (Number(raw.ts) || now || Date.now()),
        kind,
        priority: prio,
        pause: raw.pause === true,
        // pausedReason — masaüstü `pausedReason` alanı: kaydın NEDEN tutulduğu
        // ("Tur kesildi — onay bekliyor" gibi). `pause` yalnız "gönderilmez"
        // der; gerekçe şeritte görünür ve resume() YALNIZ aynı gerekçeyle
        // tutulanları çözer (kullanıcının elle tuttuğu kayıt korunur).
        pausedReason: typeof raw.pausedReason === 'string' && raw.pausedReason
          ? raw.pausedReason.slice(0, 160) : '',
        note: typeof raw.note === 'string' && raw.note ? raw.note.slice(0, 120) : '',
        // due: zamanlayıcı ile konan gönderim vakti. Geçmiş/boş değerler
        // SILINIR (0/NaN/negatif) — "due'su dolmuş" ile "due yok" aynı şey.
        due: Number.isFinite(raw.due) && raw.due > 0 ? Number(raw.due) : 0,
        tries: Math.max(0, Number(raw.tries) || 0),
      });
      if (out.length >= Q_MAX_HARD) break;
    }
    return out;
  }

  // order — kuyruğu gönderim sırasına diz: önce ÖNCELİKLİ (atlayan), sonra
  // normal; aynı öncelikte KULLANICININ verdiği sırada (pos, bağlanan ts).
  // DONDURULMUŞ kayıtlar SIRAYI bozmaz — yerinde kalır, pump atlar.
  function order(list) {
    const arr = normalize(list);
    const rank = (r) => (r.priority === 'now' ? 0 : 1);
    return arr.sort((a, b) => {
      const d = rank(a) - rank(b);
      if (d !== 0) return d;
      const p = a.pos - b.pos;
      if (p !== 0) return p;
      return a.ts - b.ts;
    });
  }

  // nextIndex — pumpQueue'in alacağı kaydın indeksi (dondurulmuşları atlar).
  // Tümü dondurulmuşsa -1. due dolmuş kayıtlar da atlanır (zamanı gelmemiş).
  // `now` verilirse due'su ilerideki kayıtlara bakılmaz; verilmezse (saf
  // sıralama denetimi) gerçek zaman kullanılır — "şu an gönderilebilir mi"
  // sorusunun TEK cevabı burada.
  function nextIndex(list, now) {
    const t = Number.isFinite(now) ? now : Date.now();
    const arr = normalize(list);
    for (let i = 0; i < arr.length; i++) {
      const r = arr[i];
      if (r.pause) continue;
      if (Number.isFinite(r.due) && r.due > t) continue;
      return i;
    }
    return -1;
  }

  // rePos — elle taşınan sırayı kalıcı yazar: dizinin sırasına göre pos
  // atanır (0, 1, 2…). Böylece sonraki normalize/order çağrıları aynı sırayı
  // yeniden üretir. Aynı pos değerlerinde ts'e düşüğü için pos'lar arasına
  // boşluk bırakılır (10'ar adım) — araya kayıt eklenince sıra kaymaz.
  function rePos(list) {
    list.forEach((r, i) => { r.pos = (i + 1) * 10; });
    return list;
  }

  // summary — kuyruk için TEK satır özet (sohbet rozeti, mobil yayın, kenar
  // çubuğu ipucu). "2 mesaj kuyrukta · 1 öncelikli · 1 dondurulmuş" gibi;
  // kuyruk boşsa boş dize. `now` verilirse VAKTİ GELMEMİŞ kayıtlar da sayılır.
  function summary(list, now) {
    const arr = normalize(list);
    if (!arr.length) return '';
    const parts = [arr.length + ' kuyrukta'];
    const prio = arr.filter((r) => r.priority === 'now').length;
    const held = arr.filter((r) => r.pause).length;
    if (prio) parts.push(prio + ' öncelikli');
    if (held) parts.push(held + ' dondurulmuş');
    const t = Number.isFinite(now) ? now : Date.now();
    const timed = arr.filter((r) => Number.isFinite(r.due) && r.due > 0 && r.due > t).length;
    if (timed) parts.push(timed + ' zamanlı');
    return parts.join(' · ');
  }

  // stripLines — mobil/uzaktan yayında kuyruk satırlarının kısa metni.
  function stripLines(list) {
    return normalize(list).map((r) => {
      const tag = r.priority === 'now' ? '[öncelikli] ' : (r.pause ? '[dondurulmuş] ' : '');
      return tag + r.text;
    });
  }

  // ── enjekte edilen API (app.js'ten) ─────────────────────────────────────
  let A = null;

  const api = {
    Q_MAX_HARD, Q_TEXT_MAX, SENT_MAX, DUE_OPTIONS, KIND_LABEL, PRIORITIES,
    qid, qText, normalize, order, nextIndex, summary, stripLines,

    init(app) {
      A = app || null;
      return api;
    },

    // ── okuma ──
    // of — sohbetin kuyruğu. App kendi deposundan okur (kalıcı alan: chat.queue).
    of(chatId) {
      if (!A) return [];
      const c = A.chatById(chatId);
      const q = c && c.queue;
      return Array.isArray(q) ? q.slice() : [];
    },

    // summaryFor — sohbetin kuyruk özeti (boşsa '').
    summaryFor(chatId) { return summary(api.of(chatId)); },

    // ── yazma ──
    // add — kuyruğa kayıt koyar. Metin boşsa reddeder (false). Tavan aşılırsa
    // en eskisi düşer (sessiz kayıp istemiyoruz ama sınır tanımsız büyümez).
    add(chatId, text, opts) {
      if (!A) return null;
      const chat = A.chatById(chatId);
      const t = qText(text);
      if (!chat || !t) return null;
      const o = opts || {};
      const list = order(chat.queue);
      const rec = {
        id: o.id || qid(),
        text: t.slice(0, Q_TEXT_MAX),
        ts: Number(o.ts) || Date.now(),
        kind: o.kind === 'proc' ? 'proc' : 'user',
        priority: o.priority === 'now' ? 'now' : 'normal',
        pause: o.pause === true,
        pausedReason: typeof o.pausedReason === 'string' ? o.pausedReason.slice(0, 160) : '',
        note: '',
        due: Number.isFinite(o.due) && o.due > 0 ? Number(o.due) : 0,
        tries: 0,
      };
      rec.pos = (list.reduce((m, r) => Math.max(m, r.pos), 0)) + 10;
      // EKLEME KONUMU (masaüstü `thread/queue/add`): `after` verilen kaydın
      // ARDINA, `index` verilen sıraya girer. İkisi de yoksa sona eklenir —
      // eski davranış korunur, çağıranlar değişmez.
      const afterId = typeof o.after === 'string' ? o.after : '';
      const anchor = afterId ? list.findIndex((r) => r.id === afterId) : -1;
      let at = Number.isInteger(o.index) ? Math.max(0, Math.min(list.length, Number(o.index))) : -1;
      if (anchor >= 0) at = anchor + 1;
      if (at >= 0) list.splice(at, 0, rec);
      else list.push(rec);
      // Tavan aşıldıysa BAŞTAN düşür: kuyruktaki en ESKİ kayıt gider, yeni
      // eklenen her zaman durur (sessiz kayıp olmasın diye sınır var ama
      // kullanıcının son yazdığı kaybolmaz).
      while (list.length > Q_MAX_HARD) {
        const i = list.findIndex((r) => r.id !== rec.id);
        list.splice(i < 0 ? 0 : i, 1);
      }
      rePos(list);
      chat.queue = list;
      A.saveDebounced();
      scheduleRender();
      return rec;
    },

    // remove — kuyruktan çıkar (kayıp kalmaz: çağıran metni başka yerde
    // kullanabilir, geri dönüşü o kaydın ta kopyasıdır).
    remove(chatId, id) {
      if (!A) return null;
      const chat = A.chatById(chatId);
      if (!chat) return null;
      const list = normalize(chat.queue);
      const i = list.findIndex((r) => r.id === id);
      if (i < 0) return null;
      const [rec] = list.splice(i, 1);
      // ÇIKARMA ÇAPASI (masaüstü `removeQueuedMessage`): kayıt NEREDEN çıktığını
      // yanında taşır. Geri koyma (restore) komşulara bakarak onu AYNI yere
      // oturtur — 40 satırlık kuyrukta yanlışlıkla çıkarılan mesaj dibe düşmez.
      rec.at = {
        index: i,
        previousMessageId: i > 0 ? list[i - 1].id : null,
        nextMessageId: list[i] ? list[i].id : null,
      };
      lastRemoved.set(chatId, rec);
      chat.queue = list;
      if (!chat.queue.length) delete chat.queue;
      A.saveDebounced();
      scheduleRender();
      return rec;
    },

    // restore — ÇIKARILAN kaydı geri koyar (masaüstü `restoreQueuedMessage`).
    // Yer, kaydın `at` çapasından bulunur: önce bir sonraki komşu, sonra bir
    // önceki, en son kaydedilen indeks. Komşular da silinmişse indeks kuyruğun
    // boyuna KIRPILIR — kayıt asla kuyruğun dışına taşmaz.
    restore(chatId, rec) {
      if (!A || !rec) return null;
      const chat = A.chatById(chatId);
      if (!chat) return null;
      const list = normalize(chat.queue);
      if (list.some((r) => r.id === rec.id)) return null; // zaten kuyrukta
      const back = normalize([rec], Date.now())[0];
      if (!back) return null;
      const at = rec.at || {};
      let i = list.findIndex((r) => r.id === at.nextMessageId);
      const p = list.findIndex((r) => r.id === at.previousMessageId);
      if (i < 0) i = p >= 0 ? p + 1 : Math.min(Math.max(Number(at.index) || 0, 0), list.length);
      delete back.at; // çapa yalnız geri koyma içindir, kuyrukta alan bırakmaz
      list.splice(i, 0, back);
      rePos(list);
      chat.queue = list;
      A.saveDebounced();
      scheduleRender();
      return back;
    },

    // undoRemove — son çıkarılan kaydı geri al (şeritteki "Geri al").
    // Sohbet başına TEK kayıt tutulur: art arda iki çıkarma, ilkini geri
    // almaz — kullanıcıya görünen son eylem geri alınır.
    undoRemove(chatId) {
      const rec = lastRemoved.get(chatId);
      if (!rec) return null;
      lastRemoved.delete(chatId);
      const back = api.restore(chatId, rec);
      if (back && A && A.toast) A.toast('Kuyruktaki mesaj geri kondu', 'ok');
      return back;
    },

    // lastRemovedFor — geri alınabilir kayıt (şerit düğmesi için; yoksa null).
    lastRemovedFor(chatId) {
      const rec = lastRemoved.get(chatId);
      return rec ? { id: rec.id, text: rec.text } : null;
    },

    // reorder — kuyruğu AÇIK kimlik listesine göre dizer (masaüstü
    // `reorderQueuedMessages`). Listede olmayan kayıtlar SONA korunur:
    // sürükle-bırak iki satırı değiştirirken üçüncüyü kaybetmez.
    reorder(chatId, ids) {
      if (!A) return false;
      const chat = A.chatById(chatId);
      if (!chat || !chat.queue) return false;
      const list = order(chat.queue);
      const map = new Map(list.map((r) => [r.id, r]));
      const out = [];
      for (const id of Array.isArray(ids) ? ids : []) {
        const key = String(id);
        const r = map.get(key);
        if (r) { out.push(r); map.delete(key); }
      }
      for (const r of map.values()) out.push(r);
      if (out.length !== list.length) return false;
      rePos(out);
      chat.queue = out;
      A.saveDebounced();
      scheduleRender();
      return true;
    },

    // holdAll — TÜM kuyruğu gerekçesiyle tut (masaüstü tur kesilince
    // `pausedReason: "Interrupted before the steer was accepted."` yazması).
    // Dönen sayı: gerçekten tutulan kayıt adedi.
    holdAll(chatId, reason) {
      const why = typeof reason === 'string' && reason ? reason.slice(0, 160) : 'tutuluyor';
      return api.setAll(chatId, { pause: true, pausedReason: why });
    },

    // resume — gerekçesi VERİLEN kayıtları çözer (masaüstü `resume`). Gerekçe
    // verilmezse tüm dondurulmuşlar çözülür. Elle tutulan (gerekçesiz) kayıt
    // bir tur kesintisinin ardından kendiliğinden gitmez.
    resume(chatId, reason) {
      const want = typeof reason === 'string' && reason ? reason.slice(0, 160) : '';
      const list = api.of(chatId);
      const hit = list.filter((r) => r.pause && (!want || r.pausedReason === want));
      if (!hit.length) return 0;
      return api.setAll(chatId, { pause: false, pausedReason: want }, hit.map((r) => r.id));
    },

    // clear — kuyruğu boşaltır.
    clear(chatId) {
      if (!A) return false;
      const chat = A.chatById(chatId);
      if (!chat) return false;
      // Boşaltma, bekleyen "geri al"ı HER durumda düşürür: son kayıt tek tek
      // çıkarılıp kuyruk alanı silinmiş olsa bile geri alma o kaydı boş
      // kuyruğa geri koymamalı. Bu yüzden erken dönüşten ÖNCE temizlenir.
      lastRemoved.delete(chatId);
      if (!chat.queue) return false;
      const had = normalize(chat.queue).length;
      delete chat.queue;
      A.saveDebounced();
      scheduleRender();
      return had > 0;
    },

    // move — sıralamayı değiştir (yukarı/aşağı). Dondurulmuş ve öncelikli
    // kayıtlar da taşınır — sıra kullanıcının elindedir. Taşıma yalnız yeri
    // değiştirmez: `pos` yeniden yazılır (aşağıdaki rePos), yoksa order()
    // bir sonraki normalize'de eski sıraya geri dönerdi.
    move(chatId, id, delta) {
      if (!A) return false;
      const chat = A.chatById(chatId);
      if (!chat) return false;
      const list = order(chat.queue);
      const i = list.findIndex((r) => r.id === id);
      const j = i + (Number(delta) || 0);
      if (i < 0 || j < 0 || j >= list.length) return false;
      const [rec] = list.splice(i, 1);
      list.splice(j, 0, rec);
      rePos(list);
      chat.queue = list;
      A.saveDebounced();
      scheduleRender();
      return true;
    },

    // update — kaydın metnini/önceliğini/notunu değiştir (düzenleme).
    update(chatId, id, patch) {
      if (!A) return null;
      const chat = A.chatById(chatId);
      if (!chat) return null;
      const list = normalize(chat.queue);
      const rec = list.find((r) => r.id === id);
      if (!rec) return null;
      const p = patch || {};
      if (p.text !== undefined) {
        const t = qText(p.text);
        if (!t) return null;
        rec.text = t.slice(0, Q_TEXT_MAX);
      }
      if (p.priority === 'now' || p.priority === 'normal') rec.priority = p.priority;
      if (p.pause !== undefined) {
        rec.pause = p.pause === true;
        // Dondurma gerekçeyi de yönetir: çözülünce gerekçe düşer (bayat not
        // kalmasın), gerekçesiz tutulunca kullanıcının kendi eylemi yazılır.
        if (!rec.pause) rec.pausedReason = '';
        else if (!rec.pausedReason) rec.pausedReason = 'elle tutuldu';
      }
      if (typeof p.pausedReason === 'string') {
        rec.pausedReason = rec.pause ? p.pausedReason.slice(0, 160) : '';
      }
      if (typeof p.note === 'string') rec.note = p.note.slice(0, 120);
      // due: 0/negatif/null → temizle (zamanlayıcı kalkar). İleri tarih → kur.
      if (p.due !== undefined) {
        const d = Number(p.due);
        rec.due = Number.isFinite(d) && d > 0 ? d : 0;
      }
      chat.queue = list;
      A.saveDebounced();
      scheduleRender();
      return rec;
    },

    // togglePause — dondurmayı aç/kapat. Dondurulmuş kayıt pump tarafından
    // atlanır; kullanıcı "turu beklet" demek istese kullanır.
    togglePause(chatId, id) {
      const list = api.of(chatId);
      const rec = list.find((r) => r.id === id);
      if (!rec) return false;
      api.update(chatId, id, { pause: !rec.pause });
      return !rec.pause;
    },

    // ── toplu eylemler ──────────────────────────────────────────────────────
    // Tek tek düğmeler 1-2 kayıt için iyi; kuyruk büyüdüğünde kullanıcı her
    // satır için üç kez tıklamak istemez. setAll — tüm kayıtlara AYNI yamayı
    // uygular (pause/due). kaç kaydın değiştiği döner (şerit özeti için).
    // onlyIds verilirse YALNIZ o kayıtlar dokunulur (resume gerekçe süzgeci).
    setAll(chatId, patch, onlyIds) {
      if (!A) return 0;
      const chat = A.chatById(chatId);
      if (!chat || !chat.queue) return 0;
      const list = normalize(chat.queue);
      const p = patch || {};
      const only = Array.isArray(onlyIds) && onlyIds.length ? new Set(onlyIds.map(String)) : null;
      let n = 0;
      for (const r of list) {
        if (only && !only.has(r.id)) continue;
        let changed = false;
        if (p.pause !== undefined && r.pause !== (p.pause === true)) { r.pause = p.pause === true; changed = true; }
        // Gerekçe: açıkça verilirse yazılır; dondurma KALKINCA kendiliğinden
        // silinir — çözülmüş kayıtta bayat "tur kesildi" notu kalmamalı.
        if (typeof p.pausedReason === 'string') {
          const next = p.pause === false ? '' : p.pausedReason.slice(0, 160);
          if (r.pausedReason !== next) { r.pausedReason = next; changed = true; }
        } else if (p.pause === false && r.pausedReason) {
          r.pausedReason = ''; changed = true;
        }
        if (p.due !== undefined) {
          const d = Number(p.due);
          const next = Number.isFinite(d) && d > 0 ? d : 0;
          if (r.due !== next) { r.due = next; changed = true; }
        }
        if (changed) n++;
      }
      if (!n) return 0;
      chat.queue = list;
      A.saveDebounced();
      scheduleRender();
      return n;
    },

    // copyText — panoya TÜM kuyruk (numaralı satırlar). 40 kayıt için 40
    // tıklama yerine tek kopyalama; panonun kapalı olduğu renderer'da
    // A.copy verilmez (app.js vermiyorsa null döner, çağıran sessiz düşer).
    async copyText(chatId) {
      const lines = api.of(chatId).map((r, i) => (i + 1) + '. ' + r.text);
      const body = lines.join('\n');
      if (!body || !A || !A.copy) return false;
      try {
        await A.copy(body);
        if (A.toast) A.toast(lines.length + ' kuyruk satırı panoya kopyalandı', 'ok');
        return true;
      } catch { return false; }
    },

    // take — pumpQueue'in alacağı kaydı SIRADAN çıkarıp döndürür. Tümü
    // dondurulmuşsa null (kuyruk yerinde kalır).
    take(chatId) {
      if (!A) return null;
      const chat = A.chatById(chatId);
      if (!chat) return null;
      const i = nextIndex(chat.queue);
      if (i < 0) return null;
      const list = order(chat.queue);
      const [rec] = list.splice(i, 1);
      rec.tries = (Number(rec.tries) || 0) + 1;
      chat.queue = list;
      if (!chat.queue.length) delete chat.queue;
      A.saveDebounced();
      scheduleRender();
      return rec;
    },

    // requeue — gönderilemeyen kaydı başa geri koyar (metin kaybolmaz).
    // tries'i korunur: kaç denemede düştüğü arayüzde görünür.
    requeue(chatId, rec) {
      if (!A || !rec) return null;
      const chat = A.chatById(chatId);
      if (!chat) return null;
      const list = order(chat.queue);
      const back = normalize([rec], Date.now())[0] || rec;
      back.pos = (list.reduce((m, r) => Math.max(m, r.pos), 0)) + 10;
      list.push(back);
      rePos(list);
      chat.queue = list;
      A.saveDebounced();
      scheduleRender();
      return back;
    },

    // ── akış entegrasyonu ──
    // enqueue — bestecideki Enter'ın çağırdığı yol. Akış sürüyorsa mesajı
    // önce koşuya iletmeyi dener (steer); iletilemezse kuyruğa alınır.
    // true: mesaj kuyrukta/iletildi (besteci temizlenebilir).
    async enqueue(chatId, text) {
      const t = qText(text);
      if (!t) return false;
      if (!A) return false;
      const chat = A.chatById(chatId);
      if (!chat) return false;
      if (A.isBusy(chatId)) {
        if (await A.steer(chat, t)) return true;
        api.add(chatId, t, { priority: A.shiftHeld ? 'now' : 'normal' });
        A.toast('Kuyruğa alındı — tur bitince gönderilecek', 'ok');
        return true;
      }
      // Meşgul değilse kuyruk BEKLEMEZ: doğrudan gönder.
      return true;
    },

    // pump — tur bittiğinde çağrılır. Sıradaki (dondurulmuş olmayan) kaydı
    // alıp gönderir; gönderim başarısızsa kayıt kuyruğa geri konur.
    pump(chatId) {
      if (!A) return false;
      const rec = api.take(chatId);
      if (!rec) return false;
      try {
        const sent = A.send(rec);
        // send false dönerse (sağlayıcı yok, kapı kapalı) metni kuyruğa geri koy.
        if (sent === false) { api.requeue(chatId, rec); return false; }
        // BAŞARILI gönderim geçmişe düşer: kuyruktan çıkan her kaydın izi
        // kalır (kullanıcı "bunu yine gönder" der, geri koyar — metin yok olmasın).
        api.sentPush(chatId, rec);
        return true;
      } catch (e) {
        api.requeue(chatId, rec);
        return false;
      }
    },

    // ── gönderim geçmişi ────────────────────────────────────────────────────
    // sentFor — kuyruktan ÇIKIP gitmiş kayıtlar (son gönderilenler). Şerit
    // "Gönderilenler" bölümü bu listeyi gösterir; bir kaydı tekrar kuyruğa
    // almak (resend) burada başlar. Geçmiş sohbetin `queueSent` alanında
    // (chat.queue'dan ayrı): diske yazılmaz (pending kalmasın diye), oturum
    // kapanınca temizlenir — yeniden gönderilecek bir şey değil, BİLGİ.
    sentFor(chatId) {
      if (!A) return [];
      const chat = A.chatById(chatId);
      const s = chat && chat.queueSent;
      return Array.isArray(s) ? s.slice() : [];
    },

    // sentPush — başarılı gönderimin izi. Ring tampon: en yeni başta, SENT_MAX
    // aşımında en eski düşer (İki ucu olan: yeni kayıp olmaz, tampon şişmez).
    sentPush(chatId, rec) {
      if (!A || !rec || !chatId) return null;
      const chat = A.chatById(chatId);
      if (!chat) return null;
      const item = { id: String(rec.id || qid()), text: qText(rec), ts: Date.now() };
      const list = Array.isArray(chat.queueSent) ? chat.queueSent.slice() : [];
      list.unshift(item);
      while (list.length > SENT_MAX) list.pop();
      chat.queueSent = list;
      return item;
    },

    // resend — geçmişten tekrar kuyruğa al. Metni elle düzenleyebilsin diye
    // metin (id değil) kopyalanır; yeni pos sorgunun SONUNA konur (sırayı
    // bozmasın — kullanıcı ilk gönderdiğinde zaten sıradı, yeni sıra değil).
    resend(chatId, sentId, opts) {
      if (!A) return null;
      const src = api.sentFor(chatId).find((r) => r.id === sentId);
      if (!src) return null;
      const o = opts || {};
      return api.add(chatId, src.text, {
        kind: o.kind === 'proc' ? 'proc' : 'user',
        priority: o.priority === 'now' ? 'now' : 'normal',
      });
    },

    // pumpAll — kapanışta/açılışta kuyrukta KALAN her şeyi dene (sağlayıcı
    // sonradan bağlanmış olabilir). Her kayıt gönderilene kadar döner.
    pumpAll() {
      if (!A) return 0;
      let n = 0;
      const chat = A.chatById(A.activeId());
      if (chat) {
        let guard = 0;
        while (api.pump(chat.id) && guard++ < Q_MAX_HARD) n++;
      }
      if (n) scheduleRender();
      return n;
    },

    // hasPaused — dondurulmuş kayıt var mı (besteci ipucu, kenar rozeti).
    hasPaused(chatId) { return api.of(chatId).some((r) => r.pause); },

    // label — kaydın rozet metni (kuyruk satırında).
    label(rec) {
      if (!rec) return '';
      if (rec.kind === 'proc') return KIND_LABEL.proc;
      if (rec.priority === 'now') return KIND_LABEL.now;
      return KIND_LABEL.user;
    },

    // ── çizim ──
    // render — kuyruk şeridini yeniden çizer. App'in kendi renderQueueStrip'i
    // yerine geçer (tek çizim yolu). Şerit sohbetin kuyruğunu gösterir;
    // taslakta (sohbet yok) gizlidir — taslak kuyruk TUTMAZ.
    render() {
      if (!A) return;
      const strip = A.$('#queueStrip');
      if (!strip) return;
      const chat = A.activeChat();
      const q = chat ? order(chat.queue) : [];
      if (!q.length) {
        if (!strip.hidden || strip.innerHTML) { strip.hidden = true; strip.innerHTML = ''; }
        stripSig = '';
        A.onStripVisibility(false);
        return;
      }
      // İmza: satır kimlikleri/metinleri/durumları + koşu durumu + gönderim
      // geçmişi. Zamana bağlı tek alan "ne zaman gönderilir" metnidir; dakika
      // kovasına indirgenir, böylece imza dakikada bir tazelenir.
      const busy = !!(chat && A.isBusy(chat.id));
      const now = Date.now();
      const sent = api.sentFor(chat.id);
      const sig = [
        chat.id,
        busy ? 1 : 0,
        q.map((r) => [r.id, r.text, r.kind || '', r.priority || '', r.pause ? 1 : 0, r.tries || 0, r.note || '',
          r.pausedReason || '',
          Number.isFinite(r.due) && r.due > 0 ? Math.round((r.due - now) / 60000) : ''].join('\u0001')).join('\u0002'),
        // "Geri al" düğmesinin varlığı da imzaya girer: yoksa çıkarma sonrası
        // şerit aynı sanılıp yeniden çizilmez ve geri alma yolu görünmez.
        lastRemoved.get(chat.id) ? 'u' : '',
        sent.map((s) => s.id + ':' + s.text).join('\u0002'),
      ].join('\u0003');
      if (sig === stripSig) return; // aynı şerit: DOM'u yeniden kurma (tıklama korunur)
      stripSig = sig;
      strip.hidden = false;
      const held = q.some((r) => r.pause);
      strip.innerHTML = api.stripHTML(q, chat);
      A.onStripVisibility(true, q.length, held);
    },

    // stripHTML — şeridin satırları. Satır eylemleri: koşuya ilet (steer) ·
    // dondur/çöz · yukarı · aşağı · düzenle · çıkar. Klavye erişimi satırın
    // kendisinden gelir (aşağıdaki onKey).
    stripHTML(q, chat) {
      const busy = !!(chat && A.isBusy(chat.id));
      const rows = q.map((r, i) => {
        const label = api.label(r);
        const isProc = r.kind === 'proc';
        const meta = [];
        if (r.priority === 'now') meta.push('sırayı atlar');
        // Gerekçe varsa genel "dondurulmuş" yerine NEDEN tutulduğu yazılır
        // (masaüstü şeridi de `pausedReason` metnini gösterir).
        if (r.pause) meta.push(r.pausedReason || 'dondurulmuş');
        if (r.tries) meta.push(r.tries + ' deneme');
        // Zamanlı kayıt: due'su geldiyse "gönderilir" uzaklığı, gelmediyse
        // ne zaman gönderileceği. Kısa metin (şerit sığsın diye) — dakika/saat.
        if (Number.isFinite(r.due) && r.due > 0) {
          const mins = Math.max(1, Math.round((r.due - Date.now()) / 60000));
          if (r.due <= Date.now()) meta.push('zamanı geldi');
          else meta.push(mins >= 60 ? Math.round(mins / 60) + ' saat sonra' : mins + ' dk sonra');
        }
        const ttl = r.note ? r.note : '';
        return `<div class="queue-item${r.priority === 'now' ? ' q-now' : ''}${r.pause ? ' q-held' : ''}" data-qid="${escA(r.id)}" data-qidx="${i}" draggable="true">
        <span class="q-badge">${escA(label)}${heldDot(r)}</span>
        <span class="q-text" title="${escA(r.text + (ttl ? '\n' + ttl : ''))}">${escA(r.text)}</span>
        ${meta.length ? `<span class="q-meta">${escA(meta.join(' · '))}</span>` : '<span class="q-meta"></span>'}
        <span class="q-acts">
          ${busy ? `<button class="q-btn" data-q-steer="${escA(r.id)}" title="Koşuya ilet (akan turun içine)">İlet</button>` : ''}
          <button class="q-btn" data-q-pause="${escA(r.id)}" title="${r.pause ? 'Dondurmayı kaldır' : 'Dondur — tur bitse bile gönderilmez'}">${r.pause ? 'Çöz' : 'Tut'}</button>
          <button class="q-btn" data-q-prio="${escA(r.id)}" title="${r.priority === 'now' ? 'Normal sıraya al' : 'Öncelikli yap — tur bitince ilk gönderilir'}">${r.priority === 'now' ? 'Normal' : 'Önce'}</button>
          <button class="q-btn q-ico" data-q-clock="${escA(r.id)}" title="Gönderim zamanı (tur bitince mi, dakika sonra mı)">${A.icon('clock', 13)}</button>
          <button class="q-btn q-ico" data-q-up="${escA(r.id)}" title="Yukarı taşı"${i === 0 ? ' disabled' : ''}>${A.icon('chev-up', 13)}</button>
          <button class="q-btn q-ico" data-q-down="${escA(r.id)}" title="Aşağı taşı"${i === q.length - 1 ? ' disabled' : ''}>${A.icon('chev-down', 13)}</button>
          <button class="q-btn q-ico" data-q-edit="${escA(r.id)}" title="Kuyruktaki mesajı düzenle">${A.icon('edit', 13)}</button>
          <button class="q-btn q-ico" data-q-rm="${escA(r.id)}" title="Kuyruktan çıkar">${A.icon('x', 13)}</button>
        </span>
      </div>`;
      }).join('');
      // Başlık sohbet ROZETİNİN aynısıdır (tek özet kaynağı: summary()).
      const undo = chat ? api.lastRemovedFor(chat.id) : null;
      const undoBtn = undo
        ? `<button class="q-btn" data-q-undo="1" title="Son çıkarılan mesajı eski yerine geri koy: ${escA(undo.text)}">Geri al</button>`
        : '';
      const head = `<div class="queue-head"><span class="q-badge">${escA(summary(q))}</span>` +
        `<span class="queue-head-note">${busy ? 'Koşu sürüyor — tur bitince sırayla gönderilir' : 'Koşu bekleniyor'}</span>` +
        undoBtn + api.qTools() + '</div>';
      // Gönderilenler: pump'ın geçmişi. Satırların üzerine tıklamak kaydı
      // kuyruğa GERİ koyar (kayıp olmaz, hızlı tekrar yolu).
      const sent = chat ? api.sentFor(chat.id) : [];
      const sentBlock = sent.length
        ? `<div class="queue-sent"><span class="q-badge">${sent.length} gönderildi</span>` +
          sent.map((s) => `<button class="q-sent-btn" data-q-back="${escA(s.id)}" title="Kuyruğa geri koy">${escA(s.text)}</button>`).join('') +
          '</div>'
        : '';
      return head + rows + sentBlock;
    },

    // qTools — başlığın sağındaki TOPLU eylemler. 1-2 kayıt için gereksizdir
    // ama kuyruk büyüdüğünde tek tek "Tut"/"Çöz" yirmi kez tıklamak değil.
    qTools() {
      return `<span class="q-tools">
        <button class="q-btn" data-q-allhold="1" title="Tümünü dondur — hiçbiri otomatik gönderilmez">Tümünü tut</button>
        <button class="q-btn" data-q-allrun="1" title="Tümünü çöz — zamanlayıcılı olanlar da hesaba katılır">Tümünü çöz</button>
        <button class="q-btn" data-q-allcopy="1" title="Tüm kuyruğu panoya kopyala">Kopyala</button>
        <button class="q-btn" data-q-allclear="1" title="Kuyruğu boşalt (bekleyen mesajlar silinir)">Boşalt</button>
      </span>`;
    },

    // wire — şeridin olaylarını bağlar (app.js init sırasında çağırır).
    wire(stripEl) {
      if (!stripEl) return;
      stripEl.addEventListener('click', async (e) => {
        const chat = A.activeChat();
        if (!chat) return;
        const q = order(chat.queue);
        const rm = e.target.closest('[data-q-rm]');
        if (rm) {
          api.remove(chat.id, rm.dataset.qRm);
          A.render();
          return;
        }
        // Geri al: son çıkarılan kayıt ÇAPASINA geri konur. Çıkarma artık
        // kayıpsız — kullanıcı yanlış satırı attıysa yeri değişmez.
        const undo = e.target.closest('[data-q-undo]');
        if (undo) {
          api.undoRemove(chat.id);
          A.render();
          return;
        }
        const steer = e.target.closest('[data-q-steer]');
        if (steer) {
          const rec = q.find((r) => r.id === steer.dataset.qSteer);
          if (!rec) return;
          if (!A.isBusy(chat.id)) { A.toast('Koşu sürmüyor — mesajı göndermek için Enter', 'err'); return; }
          if (await A.steer(chat, rec.text)) {
            api.remove(chat.id, rec.id);
            A.render();
          } else {
            A.toast('Koşuya iletilemedi — kuyrukta kaldı', 'err');
          }
          return;
        }
        const pause = e.target.closest('[data-q-pause]');
        if (pause) { api.togglePause(chat.id, pause.dataset.qPause); A.render(); return; }
        const prio = e.target.closest('[data-q-prio]');
        if (prio) {
          const rec = q.find((r) => r.id === prio.dataset.qPrio);
          if (rec) api.update(chat.id, rec.id, { priority: rec.priority === 'now' ? 'normal' : 'now' });
          A.render();
          return;
        }
        // Zamanlayıcı: saate dokununca seçim listesi çıkar. Tur bitince
        // (due yok) · 1/5/15/30/60 dk · hemen(çöz). Kayıt zamanı gelmeden
        // pump tarafından atlanır — kuyrukta bekler ama ileride gider.
        const clock = e.target.closest('[data-q-clock]');
        if (clock) {
          const rec = q.find((r) => r.id === clock.dataset.qClock);
          if (!rec) return;
          const val = await A.ask({
            title: 'Ne zaman gönderilsin?',
            text: 'Zamanı gelmeyen kayıt tur bitse bile bekler (dondurulmuş gibi atlanır).',
            value: rec.due ? String(Math.max(1, Math.round((rec.due - Date.now()) / 60000))) : '',
            okLabel: 'Ayarla',
          });
          if (val === null || val === undefined) return;
          const mins = Number(String(val).trim());
          api.update(chat.id, rec.id, { due: Number.isFinite(mins) && mins > 0 ? Date.now() + mins * 60000 : 0 });
          A.render();
          return;
        }
        const up = e.target.closest('[data-q-up]');
        if (up) { api.move(chat.id, up.dataset.qUp, -1); A.render(); return; }
        const down = e.target.closest('[data-q-down]');
        if (down) { api.move(chat.id, down.dataset.qDown, 1); A.render(); return; }
        const edit = e.target.closest('[data-q-edit]');
        if (edit) {
          const rec = q.find((r) => r.id === edit.dataset.qEdit);
          if (!rec) return;
          const val = await A.ask({
            title: 'Kuyruktaki mesajı düzenle',
            text: 'Tur bitince bu metin gönderilir.',
            value: rec.text,
            okLabel: 'Kaydet',
          });
          if (val === null || val === undefined) return;
          const next = qText(val);
          if (!next) return;
          api.update(chat.id, rec.id, { text: next });
          A.render();
          return;
        }
        // Gönderilenler: kuyruğa geri koy.
        const back = e.target.closest('[data-q-back]');
        if (back) {
          api.resend(chat.id, back.dataset.qBack);
          A.render();
          return;
        }
        // ── toplu eylemler ──
        const allHold = e.target.closest('[data-q-allhold]');
        if (allHold) {
          const n = api.setAll(chat.id, { pause: true });
          A.toast(n ? n + ' kayıt donduruldu' : 'Dondurulacak kayıt yok', n ? 'ok' : 'err');
          A.render();
          return;
        }
        const allRun = e.target.closest('[data-q-allrun]');
        if (allRun) {
          const n = api.setAll(chat.id, { pause: false, due: 0 });
          A.toast(n ? n + ' kayıt çözüldü' : 'Çözülecek kayıt yok', n ? 'ok' : 'err');
          A.render();
          return;
        }
        const allCopy = e.target.closest('[data-q-allcopy]');
        if (allCopy) { await api.copyText(chat.id); return; }
        const allClear = e.target.closest('[data-q-allclear]');
        if (allClear) {
          const n = order(chat.queue).length;
          if (!n) { A.toast('Kuyruk zaten boş', 'err'); return; }
          if (await confirmClear(chat, n)) {
            api.clear(chat.id);
            A.toast(n + ' bekleyen mesaj silindi', 'ok');
            A.render();
          }
        }
      });

      // ── sürükle-bırak ─────────────────────────────────────────────────────
      // Yukarı/aşağı düğmeleri iki kaydı değiştirir ama 40 kaydın ortasına
      // taşımak 10 tıklamadır. Sürükle-bırak: satırı tut, bırak — bırakılan
      // yerin (hedef satırın) KONUMUNA girer. Klavye kullanıcısı düğmelerden
      // yoksun kalmaz (yukarı/aşağı hâlâ var).
      let dragId = null;
      stripEl.addEventListener('dragstart', (e) => {
        const row = e.target.closest('.queue-item');
        if (!row) return;
        dragId = row.dataset.qid || null;
        row.classList.add('q-drag');
        try { if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragId || ''); } } catch { /* eski motor */ }
      });
      stripEl.addEventListener('dragover', (e) => {
        const row = e.target.closest('.queue-item');
        if (!row || !dragId) return;
        e.preventDefault(); // bırakma izni vermeden drop çalışmaz
        row.classList.add('q-dragover');
      });
      stripEl.addEventListener('dragleave', (e) => {
        const row = e.target.closest('.queue-item');
        if (row) row.classList.remove('q-dragover');
      });
      stripEl.addEventListener('drop', async (e) => {
        const row = e.target.closest('.queue-item');
        if (!row || !dragId) return;
        e.preventDefault();
        const chat = A.activeChat();
        if (!chat) return;
        const targetId = row.dataset.qid;
        if (!targetId || targetId === dragId) { clearDrag(); return; }
        // Id'ler KENDİ satır üzerinden bulunur: kimlikler DOM'dan okunur,
        // ratgele getId'lere güvenilmez (kuyrukta id tekil değilse sessiz düşer).
        const list = order(chat.queue);
        const from = list.findIndex((r) => r.id === dragId);
        let to = list.findIndex((r) => r.id === targetId);
        if (from < 0 || to < 0 || from === to) { clearDrag(); return; }
        // Bırakma yönü: hedefin ALTINA mı ÜSTÜNE mü? fare işaretçisinin
        // hedef satırın orta çizgisinin altında olması "önce" yerine
        // "sonra" demek. İmleçsiz (klavye tetikli) drop'lar yukarı kaydırılır.
        if (e.clientY != null && e.clientY !== 0) {
          const rect = row.getBoundingClientRect();
          const below = rect && e.clientY > rect.top + rect.height / 2;
          if (below && to < from) to += 1;
          if (!below && to > from) to -= 1;
        } else if (to > from) {
          to -= 1;
        }
        const [rec] = list.splice(from, 1);
        list.splice(Math.max(0, Math.min(list.length, to)), 0, rec);
        rePos(list);
        chat.queue = list;
        A.saveDebounced();
        clearDrag();
        A.render();
      });
      stripEl.addEventListener('dragend', clearDrag);
      function clearDrag() {
        dragId = null;
        stripEl.querySelectorAll('.q-drag,.q-dragover').forEach((n) => n.classList.remove('q-drag', 'q-dragover'));
      }
    },
  };

  // Satır içi kaçış (app.js'in esc'si yoksa kendi yedeği).
  function escA(s) {
    if (A && A.esc) return A.esc(s);
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // heldDot — dondurulmuş kaydın rozetinde küçük işaret.
  function heldDot(rec) { return rec && rec.pause ? ' · tutuluyor' : ''; }

  // confirmClear — "Boşalt" GERİ ALINAMAZ. Ekranda TÜM kayıtların metnini
  // gösterip onay ister (bir kaç satırı unutma riski). A.ask tek değer alanı
  // verdiği için onay da onunla yapılır — ayrı bir kapı/Electron bağımlılığı
  // modülün dışına taşınmaz. false → iptal (mesajlar güvende).
  async function confirmClear(chat, n) {
    if (!A) return true;
    const lines = normalize(chat.queue).slice(0, 10).map((r, i) => (i + 1) + '. ' + r.text);
    const more = normalize(chat.queue).length > lines.length ? '\n… ve ' + (normalize(chat.queue).length - lines.length) + ' satır daha' : '';
    const res = await A.ask({
      title: n + ' bekleyen mesaj silinsin mi?',
      text: 'Bu mesajlar kuyruktan kalıcı olarak kalkar:\n\n' + lines.join('\n') + more +
        '\n\nOnaylamak için "evet" yaz, boş/başka = vazgeç.',
      value: '',
      okLabel: 'Kuyruğu boşalt',
    });
    return String(res || '').trim().toLowerCase() === 'evet';
  }

  function scheduleRender() {
    if (pendingRender) return;
    pendingRender = setTimeout(() => {
      pendingRender = null;
      if (A) api.render();
    }, 60);
  }

  // Shift+Enter ile öncelikli kuyruk: bestecide basılı tutuluyorsa Take
  // yüksek öncelikli gider. Durum burada tutulur (app.js keydown okur).
  let shiftHeld = false;
  api.setShift = (on) => { shiftHeld = on === true; };

  // ── çıkış ──
  // Tarayıcıda: window.RemonaQueue (app.js ve HTML oradan bulur). Node
  // (check aracı) module.exports ile yükler; `module` tarayıcıda tanımsız
  // olduğu için typeof korumalısı — ESM yüklemesi bu değişkene erişemez.
  const root = typeof window !== 'undefined' ? window : globalThis;
  if (root) root.RemonaQueue = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
