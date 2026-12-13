// reMona — proje sohbetleri arası hatırlama ("recall").
//
// Neden ayrı modül: bir projede onlarca sohbet birikir ama model yalnız AÇIK
// sohbetin geçmişini görür. "Dün denediğim çözüm neydi?", "hangi dosyada
// kaldım?", "bu hatayı daha önce gördüm mü?" sorularının cevabı aynı projedeki
// DİĞER sohbetlerde yaşıyor ve o sohbetler hiçbir zaman bağlama girmiyor.
//
// DÖKÜM YERİNE İPUCU (ölçülen tasarruf): bu katman eskiden en çok 8
// konuşma parçasının SORU + CEVAP + ARAÇ İZİNİ görev metnine koyuyordu —
// kullanıcının sorusundan bağımsız bir token vergisi. "Şu dosyayı oku" diyen
// bir tur bile 8 sohbetin cevabını taşıyor, çoğu ilgisiz. Projede 26 sohbet
// biriktiğinde bu blok tek başına on binlerce karakterdir ve model onu HER
// turda yeniden öder.
//
// Şimdi görev metnine yalnız İNDEKS konur: kaç sohbet var, birkaç başlık.
// Asıl içerik, model gerçekten ihtiyaç duyduğunda `collab action:"search"`
// çağrısında gelir (bkz. providers/recall-search.js). Böylece maliyet soruyla
// ORANTILI olur: ilgisiz tur hiç ödemez, ilgili tur yalnız eşleşen 1-2
// parçayı okur.
//
// Bu katman saf fonksiyonlardır (DOM/ağ yok): verilen sohbet listesinden
// proje kapsamını hesaplar ve modele verilecek kısa "ne hatırlıyoruz" ipucunu
// üretir. Aramanın kendisi ana süreçte çalışır (depo orada okunur).
// tools/recall-check.mjs ile Electron'suz test edilir.
(function (root) {
  'use strict';

  const MAX_TITLES = 5;          // indekste gösterilecek en fazla başlık
  const TITLE_CHARS = 50;        // başlık başına karakter
  const MIN_TOKEN = 2;          // tek harfli kelimeler indekslenmez
  const MAX_QUERY_TERMS = 24;

  // Türkçe + İngilizce için gereksiz ekleri atan basit kök indirgeme. Tam
  // bir lemmatizör değil; yalnız "değişkenlik → değişken" gibi eki sohbet
  // metninde çok görülen kalıpları sohbet aramasında kullanılabilir kılar.
  //
  // ÖNEMLİ: ekler fold() SONRASI biçimde, yani ASCII harflerle yazılır.
  // fold() "ı/İ"→"i" gibi dönüşümleri yaptığı için Türkçe harfli bir ek
  // ("ları") metinde hiç bulunamazdı: "sorguları" → "sorgulari" kalıyor,
  // "lar" da tutmuyordu. Uzun ekler önce gelir; stem tek eki atar ve geriye
  // en az 3 harf bırakır (aşırı soyma olmaz).
  const SUFFIXES = [
    'lerinden', 'lerine', 'larindan', 'lardan', 'lerin', 'larin', 'lerden',
    'lerden', 'larda', 'lerde', 'lari', 'leri', 'lar', 'ler',
    'nin', 'sun', 'dan', 'tan', 'den', 'ten', 'un',
    'de', 'da', 'in', 'ye', 'ya', 'yi', 'li', 'lu', 'si', 'su', 'ca', 'ce',
    'e', 'a',
  ];

  function fold(s) {
    return String(s == null ? '' : s)
      .toLocaleLowerCase('tr')
      .replace(/[çÇ]/g, 'c').replace(/[ğĞ]/g, 'g').replace(/[ıİ]/g, 'i')
      .replace(/[öÖ]/g, 'o').replace(/[şŞ]/g, 's').replace(/[üÜ]/g, 'u')
      .replace(/[^a-z0-9_\-./\\]+/g, ' ');
  }

  function stem(word) {
    let w = word;
    if (w.length <= 4) return w;
    for (const suf of SUFFIXES) {
      if (w.length - suf.length >= 3 && w.endsWith(suf)) {
        w = w.slice(0, -suf.length);
        break;
      }
    }
    return w;
  }

  // tokenize — sorgu ve metin için aynı sözlük. Kökler geri verilir ki hem
  // "klasör" hem "klasörleri" aynı terimi yakalasın.
  function tokenize(text) {
    const out = [];
    for (const raw of fold(text).split(' ')) {
      if (!raw) continue;
      const s = stem(raw);
      if (s.length >= MIN_TOKEN) out.push(s);
      if (raw.length >= MIN_TOKEN && raw !== s) out.push(raw);
    }
    return out;
  }

  function queryTerms(query) {
    const seen = new Set();
    const out = [];
    for (const t of tokenize(query)) {
      if (seen.has(t)) continue;
      seen.add(t);
      out.push(t);
      if (out.length >= MAX_QUERY_TERMS) break;
    }
    return out;
  }

  // messageText — bir mesajın metin aynası: content doluysa o; değilse
  // zaman çizelgesindeki metin parçaları (durdurulan turda content boş kalır).
  function messageText(m) {
    const direct = Array.isArray(m && m.content)
      ? m.content.map((p) => (p && typeof p === 'object' ? (p.text || '') : String(p || ''))).join('\n')
      : String((m && m.content) == null ? '' : m.content);
    if (direct.trim()) return direct;
    return ((m && m.timeline) || [])
      .filter((x) => x.kind === 'text' && x.text)
      .map((x) => x.text).join('\n\n');
  }

  // toolLine — bir turda çalışan araçların imzası: model "dosyayı okudum"
  // dese bile dosya yolu hatırlamada güçlü bir sinyal (read_file → path,
  // edit_file/write_file → path, bash → command).
  function toolLine(m) {
    return ((m && m.timeline) || [])
      .filter((x) => x.kind === 'tool' && x.name)
      .map((x) => {
        let a = x.args;
        if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = null; } }
        const pick = a && typeof a === 'object' ? (a.path || a.file_path || a.command || a.pattern || a.query || a.glob || '') : '';
        return x.name + (pick ? ' ' + String(pick) : '');
      })
      .join(' · ');
  }

  function oneLine(s, max) {
    const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return t.length > max ? t.slice(0, max) + '…' : t;
  }

  // normPath — Windows yollarını karşılaştırılabilir hale getirir. Aynı klasör
  // "C:\Proj\app" ve "c:/proj/app" olarak da yazılabilir; yalnız küçük harfe
  // indirmek yetmez, ayırıcı karakterleri de tek biçime getirmek gerekir.
  function normPath(p) {
    return String(p == null ? '' : p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  }

  // projectScope — hangi sohbetler "aynı proje" sayılır?
  //  - projeId verilmişse yalnız o proje (alt ajanlar dahil değil);
  //  - verilmemişse çalışma alanı yolu aynı olan tüm sohbetler;
  //  - hiçbiri yoksa tüm sohbetler (tek sohbetlik projeler de yakalansın).
  // Tasarım bilinçli: eşleşme YALNIZCA proje/çalışma alanı üzerinden; benzer
  // konuşma ya da aynı adı taşıyan başka projeye karışma yok.
  function projectScope(chats, opts) {
    const o = opts || {};
    // exclude: aktif sohbet hatırlatma kapsamı DIŞINDA kalır (kendi geçmişi
    // modele zaten gider; göreve ikinci kez kopyalanmaz).
    const skip = String(o.exclude || '');
    const list = Array.isArray(chats) ? chats.filter((c) => c && !c.sub && (!skip || String(c.id) !== skip)) : [];
    const projectId = String(o.projectId || '');
    if (projectId) return list.filter((c) => String(c.projectId || '') === projectId);
    const ws = normPath(o.workspace);
    if (ws) return list.filter((c) => normPath(c.workspace) === ws);
    return list;
  }

  // internalUser — iç (sentetik) kullanıcı mesajı mı? Alt ajan raporu zarfı
  // ("[Alt ajan raporu] …"), tüketilmiş ayna kopyası ve gizli rapor mesajları
  // hatırlatmaya GİRMEZ: bu metinler başka sohbetlerin görevine sızarsa model
  // onları kendi görevi sanar (alt ajan zarfları yanlış işlenir). Yalnız
  // gerçek kullanıcı soruları taşınır.
  function internalUser(m) {
    const meta = (m && m.meta) || {};
    return !!(meta.subResults || meta.subReport || meta.consumed);
  }

  // segment — sohbeti aranabilir parçalara böler: her kullanıcı sorusu + onu
  // izleyen asistan cevabı bir "konuşma" birimi. Uzun bir sohbetin ortasından
  // tek satır bağlam çıkarmak yerine soru/cevap çifti taşınır.
  function segments(chat) {
    const out = [];
    const msgs = Array.isArray(chat && chat.messages) ? chat.messages : [];
    let cur = null;
    for (const m of msgs) {
      if (!m || m.role !== 'user' || internalUser(m)) continue;
      cur = { chatId: chat.id, title: chat.title || '(başlıksız)', projectId: chat.projectId || '', ts: m.ts || chat.createdAt || 0, q: messageText(m), a: '', tools: '', updatedAt: chat.updatedAt || chat.createdAt || 0 };
      out.push(cur);
      continue;
    }
    // İkinci geçiş: her kullanıcı turundan sonraki asistan cevabı + araç izi.
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i];
      if (!m || m.role !== 'user' || internalUser(m)) continue;
      const seg = out.find((s) => s.q === messageText(m) && s.ts === (m.ts || 0));
      if (!seg) continue;
      for (let j = i + 1; j < msgs.length; j++) {
        const n = msgs[j];
        if (!n || n.role === 'user') break;
        if (n.role === 'assistant') {
          seg.a = messageText(n);
          seg.tools = toolLine(n);
          break;
        }
      }
    }
    return out;
  }

  // score — sorgu terimleriyle örtüşme. Başlık/araç yolu eşleşmesi metinden
  // güçlü: dosya yolu hatırlamak için sorgulanır. Tüm terimler geçerse puan
  // katlanır (hem "deneme" hem "hata" arayan bir sorgu ilk sırayı alır).
  function scoreSeg(seg, terms) {
    if (!terms.length) return 0;
    const qT = fold(seg.q), aT = fold(seg.a), toolT = fold(seg.tools), titleT = fold(seg.title);
    let hits = 0;
    let weighted = 0;
    for (const t of terms) {
      let w = 0;
      if (toolT.includes(t)) w += 3;
      if (titleT.includes(t)) w += 2;
      if (qT.includes(t)) w += 2;
      if (aT.includes(t)) w += 1;
      if (w > 0) { hits++; weighted += w; }
    }
    if (!hits) return 0;
    const cover = hits / terms.length;
    return weighted * (1 + cover) * (1 + cover);
  }

  // search — proje kapsamındaki konuşmaları sorguya göre sıralar.
  // Sorgu boşsa en yeni konuşmaları döndürür ("bu projede ne yapılmış?").
  //
  // NOT: görev metnine ARTIK bu yolun çıktısı konmaz (format artık yalnız
  // başlık indeksi verir) — arama ana süreçte, providers/recall-search.js
  // üzerinden `collab action:"search"` ile yapılır. Buradaki sürüm UI'ın
  // sohbet listesinde arama yapabilmesi için korunur; iki katman aynı kapsam
  // ve aynı kök indirgeme kuralını paylaşır (tools/recall-search-check.mjs
  // bu eşleşmeyi sınar). Tavan, indeksleme için iki katmanda da 5'tir.
  function search(chats, query, opts) {
    const o = opts || {};
    const limit = Number(o.limit) > 0 ? Math.min(Math.round(Number(o.limit)), MAX_TITLES) : MAX_TITLES;
    const scope = projectScope(chats, o);
    const terms = queryTerms(query);
    const all = [];
    for (const c of scope) {
      const title = c.title || '';
      const titleTerms = queryTerms(title);
      for (const seg of segments(c)) {
        let sc = scoreSeg(seg, terms);
        // Arama terimleri sohbet BAŞLIĞINDA geçiyorsa tüm sohbet öne kalkar
        // (kullanıcı "hata" dediğinde "Hata ayıklama" başlıklı sohbet bulunur).
        if (terms.length && titleTerms.some((t) => terms.includes(t))) sc += 2;
        if (sc > 0 || !terms.length) all.push({ ...seg, score: sc });
      }
    }
    all.sort((a, b) => (b.score - a.score) || (b.updatedAt - a.updatedAt) || (b.ts - a.ts));
    return all.slice(0, limit);
  }

  // indexRows — indekste gösterilecek EN YENİ başlıklar. İçerik YOK: yalnız
  // "aranacak bir şey var mı" sorusunu ucuzca yanıtlamak için.
  function indexRows(chats, opts) {
    const o = opts || {};
    const max = Number(o.maxTitles) > 0 ? Math.round(Number(o.maxTitles)) : MAX_TITLES;
    return projectScope(chats, o)
      .slice()
      .sort((a, b) => (Number(b.updatedAt) - Number(a.updatedAt)))
      .slice(0, max)
      .map((c) => ({
        id: String(c.id || ''),
        title: oneLine(c.title || '(başlıksız)', TITLE_CHARS),
        updatedAt: Number(c.updatedAt) || Number(c.createdAt) || 0,
      }));
  }

  // format — görev metnine konan İNDEKS. Eski dökümün (8 parça × soru+cevap+
  // araç) yerine yalnız başlık listesi ve arama çağrısının nasıl yapılacağı
  // yazılır. Bloğun kendisi karakter tavanına değil, SABİT bir satır sayısına
  // bağlıdır: kaç sohbet olursa olsun görev metni şişmez.
  function format(chats, opts) {
    const o = opts || {};
    const rows = indexRows(chats, o);
    if (!rows.length) return '';
    const n = new Set(projectScope(chats, o).map((c) => String(c.id))).size;
    const lines = [o.heading || '[bu projedeki diğer sohbetler (içerik YOK — ara)]'];
    lines.push(`${n} önceki sohbet. En yeniler:`);
    for (const r of rows) {
      const date = r.updatedAt ? new Date(r.updatedAt).toLocaleDateString('tr-TR') : '—';
      lines.push(`  · "${r.title}" (${date})`);
    }
    lines.push('Bunların İÇERİĞİ yukarıda değil: daha önce bu projede çözülmüş bir şey olabileceğini düşünüyorsan `collab action:"search" query:"<anahtar sözcükler>"` ile ARA — yalnız eşleşen soru/cevaplar gelir.');
    return lines.join('\n');
  }

  // buildBlock — indeks + ipucu tek çağrıda (app.js bunu kullanır).
  function buildBlock(chats, _query, opts) {
    return { rows: indexRows(chats, opts), text: format(chats, opts) };
  }

  // hint — görev metnine eklenen tek satırlık yönlendirme. Artık modelin
  // "diğer sohbetleri de okudum" sanmasına gerek kalmaz: içerik orada değildir,
  // aranır. Satır, aracın adını ve kullanımını söyler.
  function hint(chats, opts) {
    const o = opts || {};
    const scope = projectScope(chats, o);
    const n = new Set(scope.map((c) => c.id)).size;
    if (n < 2) return '';
    const turns = scope.reduce((m, c) => m + (Array.isArray(c.messages) ? c.messages.filter((x) => x.role === 'user' && !internalUser(x)).length : 0), 0);
    return `[bağlam: bu projede ${n} önceki sohbet (${turns} soru) var ama İÇERİKLERİ bağlamda değil. ` +
      'Aynı projede daha önce çözülmüş bir şey olabilir: `collab action:"search" query:"<anahtar sözcükler>"` ile ara, bulursan kullan ve tekrarlama.]';
  }

  const api = {
    MAX_TITLES, TITLE_CHARS,
    fold, stem, tokenize, queryTerms, messageText, toolLine, oneLine,
    normPath, projectScope, segments, scoreSeg, search, indexRows, format, buildBlock, hint,
  };
  if (root) root.RemonaRecall = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);