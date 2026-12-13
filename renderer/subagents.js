// reMona — alt ajanlar (subagents).
//
// Bir alt ajan = kendi sohbet kaydı olan, kendi izin modu/çalışma alanıyla
// BAĞIMSIZ koşan bir coder görevi. Tek tetikleyici var: kullanıcı açıkça
// isterse ("alt ajan kullan", "paralel yap" vb.) görev notuyla modele
// devretme hatırlatılır; model `subagents` kontrol aracını çağırırsa koşu
// orada biter ve alt ajanlar doğar. Hepsi bitince sonuçlar ana ajana
// "Alt ajan raporu" olarak geri verilir.
// Varsayılan KAPALI: kullanıcı istemedikçe görev notu eklenmez ve modelin
// `subagents` çağrısı uygulanmaz (bkz. taskNote/maybeAuto). Composer'dan elle
// alt ajan tanımlama KALDIRILDI (eski başlık notu bunu anlatıyordu).
//
// Alt ajan sohbetleri normal sohbet kaydıdır (sub: {...} taşır) ama kenar
// çubuğunda görünmez; ana mesajdaki karttan açılır. Böylece canlı akış,
// zaman çizelgesi, durdurma ve kalıcılık yeniden kullanılır.
//
// Devir yolu: kullanıcı açıkça isterse istek `allow_subagents: true` ile gider
// ve YEREL coder döngüsü `subagents` kontrol aracını sunar; model çağırınca
// koşu `reason: subagents` ile biter, görev listesi `subagents` olayıyla
// buraya düşer. Sentez turunda bayrak kapanır (döngü olmaz).
//
// İKİ MOD (ajan döngüsü `subagent` aracının eşi; seçim modelin):
//   · ARKA PLAN (varsayılan, bu dosya): koşu biter, alt ajanlar masaüstünde
//     KART olarak paralel koşar, raporlar sentez turuyla modele döner. Kullanıcı
//     her alt ajanı canlı görür, tek tek durdurabilir, tam kaydını açabilir.
//   · ÖN PLAN (`background:false`, providers/subagent-run.js): ana süreç alt
//     ajanları KOŞUNUN İÇİNDE koşturur, raporlar `subagents` çağrısının araç
//     sonucu olur ve ana ajan AYNI koşuda devam eder. Kart doğmaz (görünürlük
//     araç kartıdır) ve bu dosyadaki yol HİÇ işlemez.
//
// Profil çözümü (agent → ek yönerge + izin tavanı + model) ANA SÜREÇTE yapılır
// (providers/subagent-catalog.js): buradaki spec ÇÖZÜLMÜŞ gelir, kart yalnız
// uygular — katalog bilgisi burada ikinci kez tutulmaz.
'use strict';

(() => {
  let A = null; // app.js'ten enjekte edilen API (init ile gelir)

  const SUB_MAX_HARD = 4;          // tek turda en fazla kaç alt ajan
  const SUB_RESULT_ROUNDS = 1;     // sonuçlardan sonra en fazla kaç sentez turu
  // İç içe alt ajan derinliği (ajan döngüsü `experimental.subagent_depth` eşi):
  // 1 = alt ajan kendi alt ajanını doğuramaz. 0 = devre dışı.
  const SUBAGENT_DEPTH_LIMIT = 1;
  // Geçici hata yedek deseni (app.js isTransientError yoksa kullanılır) ve
  // yeniden deneme aralıkları. Geçici ağ/sunucu kopmaları zaten kurtarılır;
  // buraya düşen nadir durumlarda sabır uzun tutulur.
  const SUB_TRANSIENT_RE = /wsarecv|wsasend|forcibly closed|connection reset|ECONNRESET|broken pipe|unexpected EOF|i\/o timeout|unreachable|no healthy egress|waf_block|empty payload|captcha generation|egress transport failure|model yanıtı zaman aşımı|aborted due to timeout|stream timeout|upstream timed out|fetch failed|failed to fetch|networkerror|load failed|network error|socket hang up|econnrefused|econnaborted|etimedout|eai_again|enetunreach|ehostunreach|epipe|premature close|other side closed|http 50[234]|bad gateway|service unavailable|gateway timeout|overloaded|temporarily unavailable|rate limit|too many requests|hız sınırı \(429\)/i;
  // Ana sohbetin tablosuyla AYNI düzen (check:reconnect ikisini karşılaştırır):
  // 10 deneme, kademeli artan aralıklar, 15 sn tavan, toplam ~70 sn — eski
  // 3→180 sn tablosu 10 denemede 9,4 dakika bekliyordu (20 Ekim 2026).
  const SUB_RETRY_DELAYS = [1000, 2000, 3000, 4500, 6000, 7500, 9000, 11000, 13000, 15000];
  const SUB_BLOCK_RE = /<<<SUBAGENTS>>>([\s\S]*?)<<<END_SUBAGENTS>>>/i;
  const SUB_OPEN = '<<<SUBAGENTS>>>';
  const SUB_CLOSE = '<<<END_SUBAGENTS>>>';

  const isSubChat = (chat) => !!(chat && chat.sub);

  function subCfg() {
    const s = (A.state.config && A.state.config.subagents) || {};
    const max = Math.max(1, Math.min(SUB_MAX_HARD, Math.round(Number(s.max) || 3)));
    // Devir artık kullanıcının AÇIK isteğine bağlıdır (varsayılan kapalı);
    // burada yalnız eşzamanlılık üst sınırı taşınır.
    return { max };
  }

  // ─────────────────────── görev notu (modele öğretim) ───────────────────────

  // Alt ajan devri VARSAYILAN OLARAK KAPALIDIR: kullanıcı son mesajında açıkça
  // istemedikçe görev notu eklenmez, model teşvik edilmez. Kullanıcı açıkça
  // isterse (`WANTS_SUB_RE`) devretme notu eklenir; `subagents` kontrol aracı
  // çağrılırsa koşu orada biter ve görev listesi buraya düşer.
  // "alt ajan kullanma" gibi olumsuzlama her zaman kazanır.
  const NO_SUB_RE = /(alt\s*ajan|alt\s*görev|sub\s*-?\s*agent)[a-zçğıöşü]*\s*(başlatma|kullanma|açma|devretme|isteme|olmasın|gerek\s*yok|yok)\w*|alt\s*ajansız|subagents?z\s+without|without\s+sub\s*-?\s*agents?|no\s+sub\s*-?\s*agents?/i;
  // Açık istek: "alt ajan(larla)", "paralel yap/çalıştır", "birden fazla ajan",
  // "subagent", "delege et" gibi ifadeler. Olumsuzlama (NO_SUB_RE) önce gelir.
  const WANTS_SUB_RE = /(alt\s*ajan|alt\s*görev|sub\s*-?\s*agents?|birden\s*fazla\s*ajan|eş\s*zamanlı\s*ajan|paralel\s*(ajan|çalış|koş|iş|görev|yap)|ajanlara\s*(böl|devret)|delege\s*et|subagents?\s*(kullan|başlat|çalıştır))/i;

  function lastUserText(chat) {
    const msgs = (chat && chat.messages) || [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'user' && !(msgs[i].meta && msgs[i].meta.subResults)) return String(msgs[i].content || '');
    }
    return '';
  }

  const wantsNoSubagents = (chat) => NO_SUB_RE.test(lastUserText(chat));
  // Kullanıcı bu görevde alt ajan istedi mi? Olumsuzlama kazanır.
  const wantsSubagents = (chat) => !wantsNoSubagents(chat) && WANTS_SUB_RE.test(lastUserText(chat));

  function taskNote(chat) {
    if (!chat || chat.mode !== 'agent' || isSubChat(chat)) return '';
    if ((chat.subResultRounds || 0) >= SUB_RESULT_ROUNDS) return '';
    // Kullanıcı istemediyse: tek satır, net yasak. Araç da sunulmaz
    // (allow_subagents false gider): not, model `subagents` çağırmayı
    // denerse diye değil, çağırmasın diye vardır.
    if (wantsNoSubagents(chat)) {
      return '[Alt ajanlar] Kullanıcı bu görevde alt ajan istemedi: `subagents` aracını ÇAĞIRMA, görevi kendin tamamla.';
    }
    // Açık istek yoksa: not EKLENMEZ — alt ajan devri otomatik dürtülmez.
    if (!wantsSubagents(chat)) return '';
    const cfg = subCfg();
    // Not kısa ve KOŞULLU: aracın kendi açıklaması zaten ne zaman
    // devredileceğini anlatır; burada yalnız hatırlatılır (aşırı devretmeyi
    // tetiklememek için "yalnız gerçekten bölünüyorsa" vurgusu korunur).
    return [
      '[Alt ajanlar]',
      `Kullanıcı bu görevde alt ajan istedi. Görev birbirinden bağımsız parçalara ayrılıyorsa \`subagents\` aracıyla en fazla ${cfg.max} alt ajana devret ` +
        '(her görev kendi başına yapılabilir olmalı, dosya yolları açık yazılmalı). Alt ajanlar paralel koşar, raporları sana döner, ' +
        'nihai yanıtı sen yazarsın.',
      // Mod seçimi hatırlatılır (araç açıklaması ayrıntıyı taşır): raporu
      // bekleyip AYNI koşuda işe devam etmek gerekiyorsa ön plan; iş bağımsızsa
      // ve kullanıcı canlı görmeli ise varsayılan (arka plan).
      'Raporu bekleyip aynı koşuda devam etmen gerekiyorsa `background:false` (ön plan) ver; iş bağımsızsa ve kullanıcı canlı görmeliyse varsayılan kalsın.',
    ].join('\n');
  }

  // ─────────────────────────── direktif ayıklama ───────────────────────────

  // Model yanıtının sonunda <<<SUBAGENTS>>> bloğu varsa: spec'leri döndürür ve
  // bloğu GÖSTERİMDEN temizler (content + timeline metin parçaları). Blok
  // birden çok metin parçasına bölünmüş olabilir: durum makinesiyle temizlenir.
  function extractDirective(msg) {
    const raw = String((msg && msg.content) || '');
    if (raw.indexOf(SUB_OPEN) < 0) return null;
    const m = SUB_BLOCK_RE.exec(raw);
    let specs = [];
    if (m) {
      try {
        const j = JSON.parse(String(m[1]).trim());
        if (Array.isArray(j)) specs = j;
      } catch {
        specs = [];
      }
    }
    stripFromMsg(msg);
    return specs;
  }

  function stripFromMsg(msg) {
    msg.content = String(msg.content || '')
      .replace(new RegExp(SUB_OPEN.replace(/[<>]/g, '\\$&') + '[\\s\\S]*?' + SUB_CLOSE.replace(/[<>]/g, '\\$&'), 'i'), '')
      .trim();
    if (!Array.isArray(msg.timeline)) return;
    let inside = false;
    for (const p of msg.timeline) {
      if (p.kind !== 'text') continue;
      let t = String(p.text || '');
      if (!inside) {
        const i = t.indexOf(SUB_OPEN);
        if (i < 0) continue;
        const head = t.slice(0, i);
        const j = t.indexOf(SUB_CLOSE, i);
        if (j < 0) { p.text = head; inside = true; }
        else { p.text = head + t.slice(j + SUB_CLOSE.length); }
      } else {
        const j = t.indexOf(SUB_CLOSE);
        if (j < 0) p.text = '';
        else { p.text = t.slice(j + SUB_CLOSE.length); inside = false; }
      }
    }
  }

  // ─────────────────────────── koşum ───────────────────────────

  function syncPart(part, child) {
    part.status = child.sub.status;
    const m = child.messages[child.messages.length - 1];
    if (!m) return;
    if (m.content) part.text = m.content;
    const tl = Array.isArray(m.timeline) ? m.timeline : [];
    const tools = tl.filter((p) => p.kind === 'tool');
    part.tools = tools.length;
    if (tools.length) part.lastTool = tools[tools.length - 1].name || '';
    const lastText = [...tl].reverse().find((p) => p.kind === 'text' && String(p.text || '').trim());
    part.preview = lastText ? String(lastText.text).slice(-700) : '';
    // Bekleyen onay (ask modu ya da hassas dosya): kart KAPALIYKEN de görünsün.
    // Koşu kararı burada bekler; rozet + "Onayı aç" düğmesi kullanıcıyı alt
    // ajan kaydına götürür (kart onay isteyen çağrının kendisini çizmez).
    const appr = tl.filter((p) => p.kind === 'approval' && p.status === 'pending');
    const lastAppr = appr.length ? appr[appr.length - 1] : null;
    part.pending = lastAppr ? String(lastAppr.tool || 'araç') : '';
    part.pendingSensitive = !!(lastAppr && lastAppr.reason === 'sensitive');
    part.pendingDetail = lastAppr ? String(lastAppr.detail || '') : '';
    const ag = m.meta && m.meta.agent;
    if (ag) {
      part.steps = ag.steps;
      part.toolCalls = ag.tool_calls;
      part.reason = ag.reason;
      part.durationMs = ag.duration_ms;
    }
    part.error = (m.meta && m.meta.error) || '';
    if (m.meta && m.meta.doneAt) part.endedAt = m.meta.doneAt;
    if (m.meta && m.meta.stopped && !part.error) part.status = child.sub.status = 'stopped';
  }

  async function runOne(parentChat, child, part) {
    if (A.state.stopFlags[parentChat.id]) {
      child.sub.status = part.status = 'stopped';
      return;
    }
    // İnterrupt yayılımı (ajan döngüsü `Effect.onInterrupt` eşi): ana sohbet
    // durdurulunca çalışan alt ajanlar da dursun. Bu, kullanıcının "Durdur"
    // düğmesine basmasının tüm ağacı etkilemesini sağlar.
    // Çalışma alanı ana sohbetle AYNI çözümlemeden gelir (sohbet → proje
    // klasörü → genel varsayılan); alt ajan, ana ajanın koştuğu klasörde koşar.
    const ws = child.workspace || (A.resolveWorkspace ? A.resolveWorkspace(child) : A.state.config.workspace) || '';
    if (!ws) {
      child.sub.status = 'error';
      part.status = 'error';
      part.error = 'çalışma alanı yok — alt ajan için klasör gerekli';
      return;
    }
    child.sub.status = part.status = 'running';
    part.startedAt = Date.now();
    child.messages.push({ role: 'user', content: child.sub.task, ts: Date.now() });
    A.persist();
    A.scheduleRender();

    // Geçici kopmalarda (egress tüneli yenilenirken bağlantı sıfırlanır:
    // "wsarecv: An existing connection was forcibly closed") koşu sessizce
    // yeniden denenir — 10 adım ilerlemiş bir alt ajanı kaybetmemek için.
    // Başarısız tur SİLİNMEZ: aynı asistan mesajı yeniden kullanılır; içerik
    // yeni koşunun ilk parçasında tazelenir (app.js → beginFreshAttempt).
    for (let attempt = 0; ; attempt++) {
      let reuseMsg = null;
      let resume = false;
      if (attempt > 0) {
        const prevMsg = child.messages[child.messages.length - 1];
        if (prevMsg && prevMsg.role === 'assistant' && prevMsg.meta &&
          (prevMsg.meta.error || prevMsg.meta.transient || prevMsg.meta.idleTimedOut)) {
          reuseMsg = prevMsg;
          reuseMsg.meta.reusePending = true;
          reuseMsg.meta.error = '';
          reuseMsg.meta.idleTimedOut = false;
          // KALDIĞI YERDEN: kopan denemede yapılan iş (yazılan metin + araç izi)
          // modelin [Devam] bağlamı olur ve kartta korunur. Aksi hâlde on adım
          // ilerlemiş bir alt ajan SIFIRDAN koşturuluyordu — ana sohbetteki
          // kuralın (app.js → runTurnWithRetry) aynısı.
          if (A.hasResumableWork && A.resumeFromPartial && A.hasResumableWork(reuseMsg)) {
            A.resumeFromPartial(reuseMsg);
            resume = true;
          }
        }
      }
      try {
        await A.runAgent(child, {
          noMirror: true,
          noPick: true,
          quiet: true,
          ...(reuseMsg ? { reuseMsg } : {}),
          ...(resume ? { continueFrom: true } : {}),
          onEvent: () => { syncPart(part, child); A.scheduleRender(); },
        });
      } catch (e) {
        child.sub.status = part.status = 'error';
        part.error = String((e && e.message) || e);
      }
      const last = child.messages[child.messages.length - 1];
      const err = last && last.meta && last.meta.error;
      const stopped = last && last.meta && last.meta.stopped;
      // Boşluk zaman aşımı da geçicidir: model bayt üretmedi, alt ajanın
      // 10 adımlık ilerlemesi kaybolmasın diye sessizce yeniden denenir.
      const idleOut = !!(last && last.meta && last.meta.idleTimedOut);
      const transient = idleOut || (err && (A.isTransientError ? A.isTransientError(err) : SUB_TRANSIENT_RE.test(String(err))));
      if (!err && !idleOut) break;
      if (stopped || !transient || attempt >= SUB_RETRY_DELAYS.length) break;
      if (A.state.stopFlags[parentChat.id]) break;
      part.retrying = attempt + 1;
      // Hata GİZLENMEZ: kartta hem "yeniden bağlanılıyor (reconnect)" durumu
      // hem de son hatanın metni görünür — kullanıcı alt ajanın hata aldığını
      // ve neden beklediğini anlar.
      part.retryError = err || 'model bayt üretmedi (boşluk zaman aşımı)';
      part.error = '';
      last.meta.idleTimedOut = false;
      last.meta.transient = true;
      child.sub.status = part.status = 'queued';
      A.scheduleRender();
      A.persist();
      await new Promise((r) => setTimeout(r, SUB_RETRY_DELAYS[attempt]));
      part.retrying = 0;
      delete part.retryError;
      child.sub.status = part.status = 'running';
    }

    const last = child.messages[child.messages.length - 1];
    const err = last && last.meta && last.meta.error;
    const stopped = last && last.meta && last.meta.stopped;
    part.retrying = 0;
    delete part.retryError;
    child.sub.status = err ? 'error' : stopped ? 'stopped' : 'done';
    child.sub.endedAt = Date.now();
    syncPart(part, child);
    A.persist();
    A.scheduleRender();
  }

  // spawn — spec listesinden alt ajan sohbetleri + kartları üretir, en fazla
  // `max` tanesini eşzamanlı koşturur. Bittiğinde (opts.autoContinue) sonuçlar
  // ana ajana rapor edilir.
  async function spawn(parentChat, specs, opts = {}) {
    const cfg = subCfg();
    const max = Math.max(1, Math.min(SUB_MAX_HARD, opts.max || cfg.max));
    // İzin hiyerarşisi: plan < build < full. Bir alt ajan, üstünün izninden
  // daha geniş bir izin ASLA talep edemez.
  const MODE_RANK = { plan: 0, build: 1, full: 2 };
  function clampMode(requested, parentMode) {
    const pRank = MODE_RANK[parentMode];
    if (pRank == null) return 'plan';            // üst bilinmiyorsa kısıtlı
    const rRank = MODE_RANK[requested];
    if (rRank == null) return parentMode;        // geçersiz istek → üstün izni
    return rRank > pRank ? parentMode : requested;
  }

  // Derinlik tavanı (ajan döngüsü `experimental.subagent_depth` eşi): üst sohbet
  // zaten bir alt ajan ise (subDepth >= 1) çocuk alt ajan doğuramaz. Bu,
  // modelin bilerek/bilerek iç içe devir zinciri kurmasını engeller.
  const parentDepth = parentChat.subDepth || 0;
  if (SUBAGENT_DEPTH_LIMIT > 0 && parentDepth >= SUBAGENT_DEPTH_LIMIT) {
    A.toast(`Alt ajan derinlik tavanına ulaşıldı (${SUBAGENT_DEPTH_LIMIT}) — iç içe alt ajan doğurulamaz`, 'err');
    return [];
  }

  const clean = (specs || [])
      .map((s) => ({
        title: String((s && s.title) || '').trim().slice(0, 70) ||
          String((s && s.task) || '').trim().split('\n')[0].slice(0, 48),
        task: String((s && s.task) || '').trim(),
        // Alt ajanın izni MODELİN ÇIKTISINDAN geliyordu: plan modundaki
        // bir sohbette model mode:"full" yazınca çocuk tam kabuk erişimi
        // alıyordu (prompt injection ile yetki yükseltme). Alt ajan izni
        // ÜSTÜNE ASLA çıkamaz. (Profilin izin tavanı ana süreçte ayrıca
        // uygulanır; buradaki kırpma son savunmadır.)
        mode: clampMode(s && s.mode, A.permOf(parentChat)),
        // Profil / model / oturum alanları ANA SÜREÇTE çözülür
        // (providers/subagent-catalog.js): burada yalnız TAŞINIR.
        agent: String((s && s.agent) || '').trim().slice(0, 40),
        model: String((s && s.model) || '').trim().slice(0, 160),
        session: String((s && s.session) || '').trim().slice(0, 64),
        workspace: String((s && s.workspace) || '').toLowerCase() === 'worktree' ? 'worktree' : 'inherit',
      }))
      .filter((s) => s.task)
      .slice(0, SUB_MAX_HARD);
    if (!clean.length) return [];

    // Kapsayıcı mesaj: kartlar bir asistan mesajının zaman çizelgesinde yaşar.
    const container = opts.container && parentChat.messages.includes(opts.container)
      ? opts.container
      : (() => {
          const m = { role: 'assistant', content: '', timeline: [], ts: Date.now(), meta: { subContainer: true } };
          parentChat.messages.push(m);
          return m;
        })();
    if (!Array.isArray(container.timeline)) container.timeline = [];

    const items = [];
    // Alt ajanlar en düşük eforla koşar (hızlı + ucuz); model desteklemiyorsa
    // boş kalır ve istek efor alanı göndermez.
    const subEffort = A.pickSubEffort ? A.pickSubEffort(parentChat) : 'low';
    const baseWs = A.resolveWorkspace ? A.resolveWorkspace(parentChat) : (parentChat.workspace || A.state.config.workspace || '');
    for (const spec of clean) {
      // Oturum sürdürme: aynı ana sohbetin bu alt ajanı daha önce doğduysa
      // sohbet YENİDEN KULLANILIR (kendi geçmişi, izin modu, çalışma alanı
      // korunur). Yeni sohbet açmak modelin "aynı ajanı sürdür" niyetini
      // bozardı: geçmişi olmayan bir çocuk, önceki işini bilmez.
      const resumed = spec.session
        ? A.state.chats.find((c) => c.id === spec.session && c.sub && c.sub.parentId === parentChat.id) || null
        : null;
      const childId = resumed ? resumed.id : A.uid();
      let child = resumed;
      let part = null;
      if (resumed) {
        resumed.sub.task = spec.task;
        resumed.sub.status = 'queued';
        resumed.sub.resumedAt = Date.now();
        resumed.permMode = spec.mode;
        // Profil süzgeci sürdürmede de tazelenir: kullanıcı ajan dosyasındaki
        // araç listesini değiştirdiyse eski koşunun kümesi kalmasın.
        if (Array.isArray(spec.tools) && spec.tools.length) resumed.allowedTools = spec.tools;
        else delete resumed.allowedTools;
        if (spec.injectAgentsMd === false) resumed.injectAgentsMd = false;
        else delete resumed.injectAgentsMd;
        resumed.updatedAt = Date.now();
      } else {
        let subWs = baseWs;
        let wtBranch = '';
        if (spec.workspace === 'worktree' && window.remona && window.remona.gitWorktreeCreate) {
          try {
            const wt = await window.remona.gitWorktreeCreate(baseWs, 'sa-' + childId);
            if (wt && wt.ok && wt.path) {
              subWs = wt.path;
              wtBranch = wt.branch || '';
            }
          } catch { /* yoksay */ }
        }
        child = {
          id: childId,
          title: spec.title || 'Alt ajan',
          mode: 'agent',
          // Model: profil/model geçersiz kılması varsa o, yoksa ana sohbetin
          // modeli (ana süreç doğrulanmış id'yi gönderir).
          model: spec.model || parentChat.model,
          // Ana sohbetin ÇÖZÜLMÜŞ çalışma alanı (veya yalıtılmış worktree).
          workspace: subWs,
          permMode: spec.mode,
          effort: subEffort,
          // Profil araç süzgeci + AGENTS.md anahtarı (çözüm ana süreçte yapılır;
          // burada yalnız taşınır — istek gövdesine app.js koyar).
          ...(Array.isArray(spec.tools) && spec.tools.length ? { allowedTools: spec.tools } : {}),
          ...(spec.injectAgentsMd === false ? { injectAgentsMd: false } : {}),
          messages: [],
          createdAt: Date.now(),
          updatedAt: Date.now(),
          // Derinlik: üst sohbetin derinliği + 1 (iç içe devir sınırı için).
          subDepth: parentDepth + 1,
          sub: {
            parentId: parentChat.id, title: spec.title, task: spec.task, status: 'queued', startedAt: Date.now(),
            ...(spec.agent ? { agent: spec.agent } : {}),
            ...(wtBranch ? { worktree: subWs, worktreeBranch: wtBranch } : {}),
          },
        };
        part = {
          kind: 'subagent', id: 's' + childId, chatId: childId, title: spec.title, task: spec.task,
          mode: spec.mode, status: 'queued', startedAt: Date.now(),
          ...(spec.agent ? { agent: spec.agent } : {}),
          ...(wtBranch ? { worktreeBranch: wtBranch } : {}),
        };
        A.state.chats.push(child);
      }
      // Sürdürülen oturumun kartı YENİ bir karttır (aynı sohbet, yeni koşu):
      // kullanıcı önceki koşunun kaydını kaybetmez, canlı akış ikinci kartta
      // yeniden görünür.
      if (!part) {
        const prior = child.sub.generation || 1;
        child.sub.generation = prior + 1;
        part = {
          kind: 'subagent', id: 's' + childId + '-' + child.sub.generation, chatId: childId,
          title: spec.title, task: spec.task, mode: spec.mode, status: 'queued', startedAt: Date.now(),
          ...(spec.agent ? { agent: spec.agent } : {}),
          resumed: true,
        };
      }
      container.timeline.push(part);
      items.push({ child, part });
    }
    parentChat.updatedAt = Date.now();
    A.persist();
    A.renderChatList();
    A.renderChat({ jump: true });

    let next = 0;
    const workers = Array.from({ length: Math.min(max, items.length) }, async () => {
      for (;;) {
        const i = next++;
        if (i >= items.length) return;
        await runOne(parentChat, items[i].child, items[i].part);
      }
    });
    await Promise.all(workers);

    const parts = items.map((x) => x.part);
    const done = parts.filter((p) => p.status === 'done');
    if (opts.autoContinue !== false && done.length && !A.state.stopFlags[parentChat.id]) {
      await continueWithResults(parentChat, parts);
    }
    return items;
  }

  // Sonuçları ana ajana "kullanıcı" mesajı olarak geri ver ve sentez turu koştur.
  // ajan döngüsü `SubagentCompletion.deliver` eşi: her alt ajanın sonucu yapılandırılmış
  // bir zarf taşır (state, agent, snapshot) — model raporu ayrıştırmada metin
  // düzeyinde değil, zarf düzeyinde çalışır.
  async function continueWithResults(parentChat, parts) {
    parentChat.subResultRounds = (parentChat.subResultRounds || 0) + 1;
    const okCount = parts.filter((p) => p.status === 'done').length;
    const lines = [
      `<subagent_report count="${parts.length}" completed="${okCount}">`,
      'Alt ajanlar tamamlandı. Aşağıdaki sonuçları kullanarak nihai yanıtını ver; yeni alt ajan başlatma.',
    ];
    for (const p of parts) {
      const st = p.status === 'done' ? 'completed' : p.status === 'error' ? 'error' : 'cancelled';
      const body = String(p.text || p.error || p.preview || '').trim();
      const attrs = [
        `id="${A.esc(p.chatId)}"`,
        `state="${st}"`,
        `title="${A.esc((p.title || 'Alt ajan').slice(0, 80))}"`,
        ...(p.agent ? [`agent="${A.esc(p.agent)}"`] : []),
        ...(p.steps ? [`steps="${p.steps}"`] : []),
      ];
      lines.push(`  <subagent ${attrs.join(' ')}>`);
      lines.push(A.esc(A.clipOutput(body).slice(0, 3500)));
      lines.push('  </subagent>');
    }
    lines.push('</subagent_report>');
    const content = lines.join('\n');
    // Bu mesaj modele bağlam olarak gider ama SOHBETTE GÖSTERİLMEZ (subReport):
    // alt ajanların son çıktısı ana sohbete dökülmesin; ayrıntı karttan
    // "Tam kaydı aç" ile görülür.
    parentChat.messages.push({ role: 'user', content, ts: Date.now(), meta: { subResults: true, subReport: true } });
    parentChat.updatedAt = Date.now();
    A.persist();
    A.renderChatList();
    A.renderChat({ jump: true });
    await A.runTurnWithRetry(parentChat);
  }

  // Kullanıcı alt ajan istemediği hâlde model `subagents` çağırdıysa: spec'leri
  // UYGULAMA, görevi ana ajanda sürdür (tek seferlik sistem notu + tur).
  async function refuseAndContinue(chat, last) {
    const explicitNo = wantsNoSubagents(chat);
    last.meta.subagentsRefused = true;
    chat.subagentRefusals = (chat.subagentRefusals || 0) + 1;
    A.toast(explicitNo
      ? 'Kullanıcı alt ajan istemedi — görev ana ajanda sürdürülüyor'
      : 'Alt ajanlar yalnız açık istekte çalışır — görev ana ajanda sürdürülüyor');
    if (chat.subagentRefusals <= 1) {
      chat.messages.push({
        role: 'user',
        content: '[Sistem] Kullanıcı bu görevde alt ajan istemedi; `subagents` aracını kullanma. Görevi kendin tamamla ve nihai yanıtı yaz.',
        ts: Date.now(),
        meta: { subResults: true, subResultsTitle: 'Sistem notu' },
      });
      chat.updatedAt = Date.now();
      A.persist();
      A.renderChat({ jump: true });
      await A.runTurnWithRetry(chat);
    }
    return true;
  }

  // maybeAuto — gönderim turu bittikten sonra çağrılır. Yalnız kullanıcı açıkça
  // alt ajan istediyse modelin `subagents` çağrısı uygulanır; aksi hâlde
  // spec'ler düşürülür ve görev ana ajanda sürdürülür. Model `subagents`
  // kontrol aracını çağırdıysa köprü koşuyu bitirir ve görev listesi
  // msg.meta.subagentSpecs'e düşer (SSE `subagents` olayı). Eski kayıtlar/blok
  // yolu için <<<SUBAGENTS>>> çözümlemesi yedek olarak durur.
  async function maybeAuto(chat) {
    if (!chat || chat.mode !== 'agent' || isSubChat(chat)) return false;
    if ((chat.subResultRounds || 0) >= SUB_RESULT_ROUNDS) return false;
    const last = chat.messages[chat.messages.length - 1];
    if (!last || last.role !== 'assistant' || !last.meta || last.meta.subagentsSpawned) return false;
    let specs = null;
    if (Array.isArray(last.meta.subagentSpecs)) {
      specs = last.meta.subagentSpecs;
    } else {
      specs = extractDirective(last);
    }
    if (specs === null) return false;
    last.meta.subagentsSpawned = true;
    A.persist();
    A.renderChat();
    const valid = specs.filter((s) => s && s.task);
    if (!valid.length) return false;

    // Devir yalnız AÇIK istekte. Kullanıcı istemediyse (varsayılan) modelin
    // çağrısı UYGULANMAZ: görev ana ajanda sürdürülür (tek sefer; döngü olmaz).
    if (!wantsSubagents(chat)) {
      return refuseAndContinue(chat, last);
    }

    A.toast(`${valid.length} alt ajan başlatılıyor…`);
    const items = await spawn(chat, valid, { container: last });
    if (items.length) {
      // ajan döngüsü `backgroundResult` eşi: modele yapılandırılmış onay mesajı.
      // "The subagent is working in the background (sessionID: ...). You will be
      // notified automatically when it finishes." — model alt ajanların arka
      // planda çalıştığını bilir ve gereksiz yere beklemez.
      const ids = items.map((x) => x.part.chatId).join(', ');
      const ackMsg = {
        role: 'user',
        content: `[Sistem] ${items.length} alt ajan arka planda başlatıldı (kimlik: ${ids}). ` +
          'Alt ajanlar tamamlandığında otomatik bildirim alacaksın. ' +
          'Bu sırada bağımsız işlere devam edebilir veya kullanıcıya kısa bir özet verebilirsin.',
        ts: Date.now(),
        meta: { subResults: true, subReport: true },
      };
      chat.messages.push(ackMsg);
      chat.updatedAt = Date.now();
      A.persist();
      A.renderChat({ jump: true });
      const done = items.filter((x) => x.part.status === 'done').length;
      A.toast(`Alt ajanlar bitti: ${done}/${items.length} tamamlandı`, done === items.length ? 'ok' : 'err');
    }
    return true;
  }

  // ─────────────────────────── görünüm ───────────────────────────

  const STATUS_LABEL = { queued: 'sırada', running: 'çalışıyor', done: 'tamamlandı', error: 'hata', stopped: 'durduruldu' };

  function statusChip(p) {
    const st = p.status;
    // Yeniden bağlanma sürerken durum "sırada" değil: kullanıcı alt ajanın
    // koptuğunu ve yeniden bağlanıldığını çip üzerinde de görsün.
    if (p.retrying) return `<span class="sub-chipx warn">yeniden bağlanıyor (reconnect)</span>`;
    const cls = st === 'done' ? 'ok' : st === 'error' ? 'err' : st === 'running' ? 'run' : '';
    return `<span class="sub-chipx ${cls}">${STATUS_LABEL[st] || st}</span>`;
  }

  function cardHTML(p, msgIdx, tIdx) {
    const st = p.status;
    const running = st === 'running' || st === 'queued';
    // Kompakt varsayılan: kartlar KAPALI gelir (yer kaplamasın). Kullanıcı
    // başlığa tıklayınca açılır; açıkken görev + canlı akış + sonuç görünür.
    const open = p.uiOpen === true;
    const stat = running
      ? '<span class="spinner"></span>'
      : st === 'error'
        ? `<span class="tstatus err">${A.ICON('x', 13)}</span>`
        : st === 'stopped'
          ? `<span class="tstatus warn">${A.ICON('clock', 13)}</span>`
          : `<span class="tstatus ok">${A.ICON('check', 13)}</span>`;
    const chips = [statusChip(p)];
    chips.push(`<span class="sub-chipx">${A.esc((A.PERM_MODES[p.mode] && A.PERM_MODES[p.mode].label) || p.mode || '')}</span>`);
    // Profil etiketi (varsa): alt ajanın hangi TİP olarak çağrıldığı görünsün —
    // "explore" salt-okur bir koşudur, "general" üstün izniyle çalışır.
    if (p.agent) chips.push(`<span class="sub-chipx">${A.esc(p.agent)}</span>`);
    // Sürdürülen oturum ayrı işaretlenir: aynı alt ajan, ikinci koşu (geçmişi
    // korunur). Kullanıcı "bu neden yeni bir kart" diye sormasın.
    if (p.resumed) chips.push('<span class="sub-chipx">sürdürme</span>');
    if (p.pending) chips.push(`<span class="sub-chipx warn">${A.ICON('lock', 12)} izin bekliyor</span>`);
    if (p.steps) chips.push(`<span class="sub-chipx">${p.steps} adım</span>`);
    if (p.tools) chips.push(`<span class="sub-chipx">${p.tools} araç</span>`);
    if (p.durationMs) chips.push(`<span class="sub-chipx">${(p.durationMs / 1000).toFixed(1)} sn</span>`);

    let body = '';
    if (open) {
      const bits = [`<div class="sub-task">${A.esc(p.task || '')}</div>`];
      // Sonuç metni sohbette GÖSTERİLMEZ (alt ajanın son çıktısı ana sohbete
      // dökülmesin); yalnız başlık chip'leri + "Tam kaydı aç" ile erişilir.
      // Koşarken canlı ilerleme (son çıktı değil) gösterilir.
      if (p.pending) {
        // Onay bekleyen alt ajan: neyin sorulduğunu ve nereye gidileceğini söyle.
        bits.push(`<div class="sub-live">${A.ICON('lock', 12)} ${A.esc(p.pendingSensitive ? 'Hassas dosya — izin bekliyor: ' : 'İzin bekliyor: ')}${A.esc(p.pendingDetail.slice(0, 200) || p.pending)}</div>`);
      } else if (running) {
        if (p.retrying) {
          // Kopma anı: hata gizlenmez — durum + son hatanın metni birlikte.
          bits.push(`<div class="sub-live">${A.esc('bağlantı koptu — yeniden bağlanılıyor (reconnect) · ' + p.retrying + '/' + SUB_RETRY_DELAYS.length + ' deneme')}</div>`);
          if (p.retryError) bits.push(`<div class="msg-error live">${A.ICON('warn', 13)} <span>son hata: ${A.esc(p.retryError)}</span></div>`);
        } else {
          const live = [p.lastTool ? `→ ${p.lastTool}` : 'düşünüyor…', p.preview || ''].filter(Boolean).join('\n');
          bits.push(`<div class="sub-live">${A.esc(live)}</div>`);
        }
      } else if (st === 'error') {
        bits.push(`<div class="msg-error">${A.ICON('warn', 13)} <span>${A.esc(p.error || 'bilinmeyen hata')}</span></div>`);
      } else {
        bits.push('<div class="dim" style="font-size:11.5px;">Sonuç ana ajana iletildi — ayrıntı için "Tam kaydı aç".</div>');
      }
      const acts = [p.pending
        ? `<button class="btn-ghost" data-sub-open="${p.chatId}">Onay kartını aç</button>`
        : `<button class="btn-ghost" data-sub-open="${p.chatId}">Tam kaydı aç</button>`];
      if (running && !p.pending) acts.push(`<button class="btn-ghost" data-sub-stop="${p.chatId}">Durdur</button>`);
      else if (!running) acts.push(`<button class="btn-ghost" data-sub-retry="${msgIdx}:${tIdx}">Yeniden çalıştır</button>`);
      bits.push(`<div class="sub-acts">${acts.join('')}</div>`);
      bits.push(`
        <form class="sa-msg-bar" data-sub-form="${p.chatId}">
          <input class="sa-msg-input" type="text" placeholder="Alt ajana doğrudan talimat yaz… (Enter)" aria-label="Alt ajan mesajı" />
          <button type="submit" class="btn-ghost" style="padding:2px 8px;font-size:11px;">Gönder</button>
        </form>
      `);
      body = `<div class="sub-body">${bits.join('')}</div>`;
    }

    // Koşarken KAPALI kartta tek satır canlı özet — kart şişmeden ilerleme
    // görünür. Onay beklerken özet yerine kararın beklediği yazılır: kullanıcı
    // kartı açmadan da "burada izin bekleniyor" gerçeğini görür.
    const mini = (!open && running)
      ? (p.pending
        ? `<div class="sub-mini">${A.ICON('lock', 12)} ${A.esc(p.pendingSensitive ? 'Hassas dosya — izin bekliyor' : 'İzin bekliyor')}: ${A.esc((p.pendingDetail || p.pending).slice(0, 140))}</div><div class="sub-acts"><button class="btn-ghost" data-sub-open="${p.chatId}">Onay kartını aç</button></div>`
        : p.retrying
          ? `<div class="sub-mini">${A.esc('bağlantı koptu — yeniden bağlanılıyor (reconnect) · ' + p.retrying + '/' + SUB_RETRY_DELAYS.length)}</div>`
          : `<div class="sub-mini">${A.esc(p.lastTool ? '→ ' + p.lastTool : 'çalışıyor…')}</div>`)
      : '';

    return `
      <div class="sub-card ${st}" data-sub-part="${msgIdx}:${tIdx}">
        ${running ? '<div class="sub-progress"><i></i></div>' : ''}
        <div class="sub-head" data-sub-toggle="${msgIdx}:${tIdx}">
          ${stat}
          <span class="sub-title">${A.ICON('nodes', 13)} ${A.esc(p.title || 'Alt ajan')}</span>
          <span class="grow"></span>
          <span class="sub-chips">${chips.join('')}</span>
          ${st !== 'running' ? `<span class="r-chevron">${A.ICON('chevron', 12)}</span>` : ''}
        </div>
        ${mini}
        ${body}
      </div>`;
  }

  // Alt ajan sohbeti açıkken ana sohbete dönüş şeridi.
  function bannerHTML(chat) {
    if (!isSubChat(chat)) return '';
    const parent = A.state.chats.find((c) => c.id === chat.sub.parentId);
    const st = chat.sub.status;
    return `<span>${A.ICON('nodes', 13)} Alt ajan · <b>${A.esc(chat.sub.title || chat.title || '')}</b></span>
      <span class="sub-chipx ${st === 'done' ? 'ok' : st === 'error' ? 'err' : st === 'running' ? 'run' : ''}">${STATUS_LABEL[st] || st}</span>
      <span class="grow"></span>
      <button class="btn-ghost" id="subBackBtn" ${parent ? '' : 'disabled'}>Ana sohbete dön</button>`;
  }

  // ─────────────────────────── etkileşim ───────────────────────────

  // Tıklama / form: kart aç/kapa, durdur, yeniden çalıştır, tam kaydı aç, doğrudan mesaj.
  function handleClick(e, chat) {
    const form = e.target.closest('[data-sub-form]');
    if (form && e.type === 'submit') {
      e.preventDefault();
      const inp = form.querySelector('.sa-msg-input');
      const text = inp ? inp.value.trim() : '';
      if (!text) return true;
      const subId = form.dataset.subForm;
      const child = A.state.chats.find((c) => c.id === subId);
      if (child) {
        if (A.isStreaming(child.id) && typeof A.steer === 'function') {
          A.steer(child.id, text);
          A.toast('Mesaj alt ajana iletildi (tur ortası)', 'ok');
        } else {
          child.messages.push({ role: 'user', content: text, ts: Date.now() });
          child.sub.status = 'queued';
          A.persist();
          A.renderChat();
          A.runTurnWithRetry(child);
        }
        if (inp) inp.value = '';
      }
      return true;
    }
    const open = e.target.closest('[data-sub-open]');
    if (open) {
      A.selectChat(open.dataset.subOpen);
      return true;
    }
    const stop = e.target.closest('[data-sub-stop]');
    if (stop) {
      const subId = stop.dataset.subStop;
      A.requestStop(subId, 'alt ajan durduruldu');
      // Akış yoksa requestStop hiçbir şeyi kesmez: kart "çalışıyor" kalır ve
      // Durdur ölü bir düğme olur (kullanıcı basar, hiçbir şey olmaz). Bu durum
      // koşu ortasında düşen bir alt ajandan gelir (akış bitti, kayıt "running"
      // kaldı) — kart burada kapatılır. Açılış toparlaması (recoverStale) yalnız
      // yeniden başlatmada çalışır; koşu sırasında oluşan bu durumu kapsamaz.
      if (typeof A.isStreaming === 'function' && !A.isStreaming(subId)) {
        const ch = A.state.chats.find((c) => c.id === subId);
        if (ch && ch.sub && (ch.sub.status === 'running' || ch.sub.status === 'queued')) {
          ch.sub.status = 'stopped';
          ch.sub.endedAt = ch.sub.endedAt || Date.now();
          const last = ch.messages[ch.messages.length - 1];
          if (last && last.meta && !last.meta.error) last.meta.stopped = true;
          for (const m of chat.messages || []) {
            for (const p of m.timeline || []) {
              if (p.kind === 'subagent' && p.chatId === subId
                && (p.status === 'running' || p.status === 'queued')) {
                p.status = 'stopped';
                p.retrying = 0;
                delete p.retryError;
                p.endedAt = p.endedAt || Date.now();
              }
            }
          }
          A.persist();
          A.renderChat();
        }
      }
      return true;
    }
    const retry = e.target.closest('[data-sub-retry]');
    if (retry) {
      const [mi, ti] = retry.dataset.subRetry.split(':').map(Number);
      const m = chat.messages[mi];
      const p = m && Array.isArray(m.timeline) ? m.timeline[ti] : null;
      if (p && p.kind === 'subagent') rerun(chat, m, p);
      return true;
    }
    const toggle = e.target.closest('[data-sub-toggle]');
    if (toggle) {
      const [mi, ti] = toggle.dataset.subToggle.split(':').map(Number);
      const m = chat.messages[mi];
      const p = m && Array.isArray(m.timeline) ? m.timeline[ti] : null;
      if (p && p.kind === 'subagent') {
        p.uiOpen = !(p.uiOpen === true);
        A.renderChat();
      }
      return true;
    }
    return false;
  }

  async function rerun(parentChat, containerMsg, part) {
    const child = A.state.chats.find((c) => c.id === part.chatId);
    if (!child) { A.toast('Alt ajan kaydı bulunamadı', 'err'); return; }
    if (A.isStreaming(child.id)) return;
    child.messages = [];
    child.sub.status = 'queued';
    part.status = 'queued';
    part.uiOpen = true;
    part.text = '';
    part.error = '';
    part.preview = '';
    part.steps = 0;
    A.renderChat();
    await runOne(parentChat, child, part);
  }

  // ─────────────────────────── kullanıcı akışı ───────────────────────────
  //
  // Elle alt ajan tanımlama (modal) KALDIRILDI: devir tamamen modele
  // bırakılmıştır — model isterse `subagents` kontrol aracını çağırır.

  // ─────────────────────────── yaşam döngüsü ───────────────────────────

  // Bir sohbet silinince alt ajanları da gider (kartları da onlarla yaşar).
  function deleteChildren(parentId) {
    const kids = A.state.chats.filter((c) => isSubChat(c) && c.sub.parentId === parentId);
    for (const k of kids) {
      const st = A.state.streams && A.state.streams[k.id];
      if (st) { try { st.ctrl.abort(); } catch { /* yoksay */ } delete A.state.streams[k.id]; }
      delete A.state.pendingAtts[k.id];
    }
    A.state.chats = A.state.chats.filter((c) => !(isSubChat(c) && c.sub.parentId === parentId));
    return kids.length;
  }

  // Ana sohbet durdurulunca çalışan alt ajanlar da dursun.
  function stopAll(parentId, reason) {
    for (const c of A.state.chats) {
      if (isSubChat(c) && c.sub.parentId === parentId) A.requestStop(c.id, reason || 'ana sohbet durduruldu');
    }
  }

  function countRunning(parentId) {
    return A.state.chats.filter((c) => isSubChat(c) && (!parentId || c.sub.parentId === parentId) && (c.sub.status === 'running' || c.sub.status === 'queued')).length;
  }

  function handleBackClick() {
    const c = A.activeChat();
    if (!c || !isSubChat(c)) return false;
    const parent = A.state.chats.find((x) => x.id === c.sub.parentId);
    if (parent) A.selectChat(parent.id);
    return true;
  }

  // recoverStale — uygulama kapanıp açıldığında akışlar ölmüştür ama kayıtlar
  // "running" kalır; kartlar sonsuza dek döner. Açılışta çalışan/sırada olan
  // her alt ajan ve kart "durduruldu"ya çevrilir (yeniden çalıştırılabilir).
  function recoverStale() {
    let n = 0;
    for (const c of A.state.chats) {
      if (isSubChat(c) && (c.sub.status === 'running' || c.sub.status === 'queued')) {
        c.sub.status = 'stopped';
        c.sub.endedAt = c.endedAt || Date.now();
        const last = c.messages[c.messages.length - 1];
        if (last && last.meta) {
          last.meta.stopped = true;
          // Canlı koşu/yeniden deneme işaretleri kayıtta kalmaz: açılışta
          // "yeniden deneniyor" görünen ama arkasında akış olmayan yarım
          // mesaj kalmasın (ana sohbetlerde recoverInterrupted ile aynı iş).
          delete last.meta.running;
          delete last.meta.retrying;
          delete last.meta.retryAttempt;
          delete last.meta.retryError;
          delete last.meta.transient;
          delete last.meta.reusePending;
          delete last.meta.idleTimedOut;
        }
        n++;
      }
    }
    for (const chat of A.state.chats) {
      if (isSubChat(chat)) continue;
      for (const m of chat.messages || []) {
        for (const p of m.timeline || []) {
          if (p.kind === 'subagent' && (p.status === 'running' || p.status === 'queued')) {
            p.status = 'stopped';
            p.retrying = 0;
            delete p.retryError;
            p.endedAt = p.endedAt || Date.now();
            n++;
          }
        }
      }
    }
    if (n) {
      A.persist();
      A.renderChatList();
      A.renderChat();
    }
    return n;
  }

  function init(api) {
    A = api;
    const back = document.querySelector('#subBackBtn');
    if (back) back.onclick = () => handleBackClick();
    // Yarım kalmış koşuları temizle (uygulama yeniden başlatıldıysa).
    try { recoverStale(); } catch (e) { console.warn('alt ajan toparlama:', e); }
  }

  window.RemonaSubagents = {
    init,
    taskNote,
    maybeAuto,
    spawn,
    cardHTML,
    bannerHTML,
    handleClick,
    handleBackClick,
    deleteChildren,
    stopAll,
    countRunning,
    recoverStale,
    wantsNoSubagents,
    wantsSubagents,
    isSubChat,
    subCfg,
    extractDirective,
  };
})();
