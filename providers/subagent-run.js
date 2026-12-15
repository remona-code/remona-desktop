// reMona — alt ajanların ÖN PLAN (bloklayan) koşusu (ANA SÜREÇ).
//
// ajan döngüsü `subagent` aracı VARSAYILAN OLARAK BLOKLAR: alt ajan çalışır,
// nihai metni araç sonucu olarak döner ve ana ajan AYNI koşuda devam eder
// (session/subagent.ts: `jobs.block` → `output`). Bizim varsayılan yolumuz
// farklıdır ve öyle kalır (koşu biter, alt ajanlar masaüstünde KART olarak
// paralel koşar, raporlar sentez turuyla döner — bkz. renderer/subagents.js).
// Bu modül ajan döngüsü yolunu da mümkün kılar: `subagents` çağrısında
// `background:false`.
//
// Sözleşme (ajan döngüsü eşi):
//   · ÇOCUK TEMİZ BAĞLAMLA BAŞLAR: ana koşunun geçmişi taşınmaz — görev
//     metninde ne varsa o bilinir (ajan döngüsü: "new child sessions start with
//     fresh context"). `session` ile sürdürmede yalnız o oturumun kendi
//     görevi + son metni geri verilir.
//   · ÇOCUK OLAYLARI ANA AKIŞA SIZMAZ: çocuğun kendi `emit`i vardır; ana SSE
//     akışına yalnız muhasebe (usage → cost) geçer, koşu olayları geçmez.
//     Kart, devretme çağrısının kendi araç kartıdır; rapor o kartın çıktısıdır.
//   · ÇOCUK İZNİ ÜSTÜNÜ AŞAMAZ: mod çağıranda (agent.js) kırpılır; derinlik
//     tavana gelince çocuğa `subagents` aracı HİÇ sunulmaz (iç içe doğurma
//     durur — ajan döngüsü `experimental.subagent_depth`, varsayılan 1).
//   · SONUÇ ZARFLA DÖNER: <subagent id="s1" agent="explore" state="completed">
//     …</subagent> — `id`, AYNI koşuda `session` alanıyla sürdürülebilir.
//   · KOORDİNASYON DEFTERİ ÇOCUKLARA GEÇMEZ (collab: null): çocuk ana ajanın
//     işinin PARÇASIDIR, ana ajanın tuttuğu yolu yazabilmelidir. Aksi hâlde
//     ana ajanın kendi claim'i çocuğunu kilitlerdi.
//
// Bilinçli sınır (dürüst not): çocuğun dosya değişiklikleri ana koşunun
// `files_changed` listesine KARIŞMAZ — ana koşu yalnız kendi anlık
// görüntüsüyle karşılaştırılabilir yolları bildirir. Çocuğun değiştirdiği
// dosyalar rapor zarfında ve (varsa) çocuğun `snapshot` kimliğinde görünür;
// ana ajan bunları kullanıcıya bildirir.
'use strict';

const { MODE_RANK } = require('./subagent-catalog');
const runEvents = require('./run-events');

// İç içe alt ajan derinliği: 1 = alt ajan kendi alt ajanını doğuramaz.
const SUBAGENT_DEPTH_LIMIT = 1;
// Tek ön plan çağrısında eşzamanlı koşacak alt ajan tavanı.
const SUBAGENT_RUN_MAX = 8;
// Rapora giren metin tavanları (alt ajan başına / raporun tamamı).
const SUBAGENT_REPORT_CHARS = 6000;
const SUBAGENT_REPORT_TOTAL = 24000;
// Sürdürmede geri verilen önceki görev/sonuç metni tavanı.
const SUBAGENT_SESSION_CHARS = 4000;

// sessionIdFor — ön plan oturum kimlikleri kısa ve kararlıdır (s1, s2 …):
// model bunları rapor zarfından okuyup `session` alanına yazar.
function sessionIdFor(index) {
  return 's' + (index + 1);
}

// attrValue — zarf özniteliğinde tırnak/açı parantezi ve satır sonu taşımaz
// (rapor metni kullanıcı/model çıktısı olabilir; zarf bozulmamalı).
function attrValue(v, max = 120) {
  return String(v == null ? '' : v).replace(/["<>\r\n]+/g, ' ').trim().slice(0, max);
}

// envelope — ajan döngüsü sonuç zarfı (`<subagent sessionID=… state=…>`).
// `snapshot` varsa geri alma noktası da taşınır: çocuğun koşusu kendi anlık
// görüntüsünü kaydeder, kullanıcı o değişiklikleri ayrıca geri alabilir.
function envelope({ id, agent, state, title, text, snapshot }) {
  const attrs = [`id="${attrValue(id)}"`];
  if (agent) attrs.push(`agent="${attrValue(agent)}"`);
  attrs.push(`state="${attrValue(state, 24)}"`);
  if (title) attrs.push(`title="${attrValue(title, 80)}"`);
  if (snapshot) attrs.push(`snapshot="${attrValue(snapshot)}"`);
  return `<subagent ${attrs.join(' ')}>\n${String(text == null ? '' : text)}\n</subagent>`;
}

// profileModeFor — profilin izin tavanını üstün moduna indirger; çocuk izni
// üstü AŞAMAZ. Bilinmeyen mod güvenli tarafa düşer (üstün modu ya da plan).
function profileModeFor(profileMode, parentMode) {
  const p = MODE_RANK[String(parentMode || '')];
  if (p == null) return 'plan';
  const r = MODE_RANK[String(profileMode || '')];
  if (r == null) return String(parentMode);
  return r > p ? String(parentMode) : String(profileMode);
}

// Aynı ana koşu `subagents` aracını birden çok kez çağırabilir; her çağrıda
// indeks 0'dan başlar. Çocuk koşu kimliği SADECE indekse bağlı kalırsa iki
// ayrı çocuk AYNI runId'yi alır ve defter dosyaları karışırdı. `@<damga>` eki
// TEKİL yürütme kimliği verir; kök/üst çözümü `run-events.parentOf` bu eki
// tanır (kök ve parent DEĞİŞMEZ).
let childRunSeq = 0;
function nextChildRunTag() {
  childRunSeq += 1;
  return Date.now().toString(36) + '-' + childRunSeq.toString(36);
}

// childRequestFor — çocuk isteği ana istekten TÜRETİLİR (sağlayıcı, arama
// ayarları, çalışma alanı, tam erişim kapısı aynı kalır); yalnız görev, model,
// mod, kimlikler ve derinlik değişir. `budget_usd` DEVredilmez (0): çocuk kendi
// TAVANINI kurmaz, çift sayım olmaz. B03: bütçe artık tavan alanıyla değil,
// `root_run_id` ile paylaşılan rezervasyon defterinden uygulanır — çocuk
// çağrıdan önce aynı kök defterden rezerve eder (bkz. providers/spend-ledger.js).
function childRequestFor({ request, task, index, model, mode, depth, limit = SUBAGENT_DEPTH_LIMIT, runTag = '' }) {
  const parentChat = String(request.chat_id || '');
  const parentRun = String(request.run_id || '');
  // B01 kimlik zinciri: çocuk AYNI kök görevi taşır. Kök ve taskId üst
  // istekten (varsa) devralınır; yoksa runId'nin `:sub` zincirinden türetilir
  // (run-events.identityOf TEK kural). Çocuğun kendi denemesi her zaman 1'dir;
  // parentRunId bir üst KOŞU kimliğidir (sohbet kimliği değil).
  const parentIdentity = runEvents.identityOf({
    runId: parentRun,
    taskId: request.task_id,
    rootRunId: request.root_run_id,
    parentRunId: request.parent_run_id,
    attempt: request.attempt,
  });
  return {
    ...request,
    task: String(task.task || ''),
    model,
    mode,
    history: Array.isArray(task.history) ? task.history : [],
    images: null,
    chat_id: parentChat ? `${parentChat}#sub${index + 1}` : '',
    run_id: parentRun ? `${parentRun}:sub${index + 1}${runTag ? '@' + runTag : ''}` : '',
    // Kalıcı görev zinciri (defter satırlarına yazılır).
    task_id: parentIdentity.taskId,
    root_run_id: parentIdentity.rootRunId,
    parent_run_id: parentRun,
    attempt: 1,
    agent_kind: 'subagent',
    agent_parent: parentChat,
    agent_title: String(task.title || 'Alt ajan'),
    subagent_depth: depth,
    allow_subagents: depth < limit,
    plan_handoff: false,
    budget_usd: 0,
    // Profil araç süzgeci + AGENTS.md anahtarı (agent.js normalizeSubagentTasks
    // profil kaydından çözer; görev burada çocuk isteğine geçer).
    ...(Array.isArray(task.tools) && task.tools.length ? { allowed_tools: task.tools.slice(0, 200) } : {}),
    ...(task.injectAgentsMd === false ? { agents_md: false } : {}),
  };
}

// reportText — modele dönen rapor: her alt ajanın kendi zarfı + sürdürme notu.
function reportText(results, { sessions = new Map() } = {}) {
  const list = Array.isArray(results) ? results : [];
  const ok = list.filter((r) => r.state === 'completed').length;
  const lines = [`Ön plan alt ajan koşusu — ${ok}/${list.length} tamamlandı.`];
  let used = lines[0].length;
  for (const r of list) {
    const body = String(r.text || '').slice(0, Math.max(0, SUBAGENT_REPORT_TOTAL - used));
    used += body.length;
    lines.push(envelope({ id: r.id, agent: r.agent, state: r.state, title: r.title, text: body, snapshot: r.snapshot }));
    if (used >= SUBAGENT_REPORT_TOTAL) {
      lines.push('(rapor tavanı doldu — kalan alt ajan metinleri kırpıldı)');
      break;
    }
  }
  const continuable = list.filter((r) => sessions.has(r.id)).map((r) => r.id);
  if (continuable.length) {
    lines.push(`Sürdürmek için aynı koşuda tekrar çağır: subagents { background: false, tasks: [{ session: "${continuable[0]}", task: "…" }] }`);
  }
  return lines.join('\n\n');
}

// runForeground — görevleri koşar, rapor metnini döndürür. `parallel` çağıranın
// kendi eşzamanlılık yardımcısıdır (agent.js runParallel): tek yerde tavan
// uygulanır, sıra korunur.
async function runForeground(opts) {
  const {
    runAgent, parallel, provider, request, model, mode, tasks,
    depth = 0, limit = SUBAGENT_DEPTH_LIMIT, signal, log = () => {},
    resolveAuth, approve, question, backgrounds = null, accountUsage = () => {},
    browserCall = null, computer = null, computerEnabled = false,
    imageGenEnabled = false, imageGenConfig = null,
    sessions = new Map(),
  } = opts;
  const childDepth = depth + 1;
  const list = (Array.isArray(tasks) ? tasks : []).slice(0, SUBAGENT_RUN_MAX);

  const runOne = (task, index) => async () => {
    const state = { done: null, err: '' };
    // Sürdürme: aynı koşuda doğmuş oturum varsa kimliği korunur ve yalnız o
    // oturumun görevi + son metni bağlam olarak geri verilir.
    const prev = task.session ? sessions.get(task.session) : null;
    const id = prev ? String(task.session) : sessionIdFor(index);
    if (prev) {
      task.history = [
        { role: 'user', content: String(prev.task || '').slice(0, SUBAGENT_SESSION_CHARS) },
        { role: 'assistant', content: String(prev.text || '').slice(0, SUBAGENT_SESSION_CHARS) },
      ];
    }
    const childRequest = childRequestFor({
      request, task, index, model: task.model || model, mode: task.mode || mode, depth: childDepth, limit,
      runTag: nextChildRunTag(),
    });
    // B01: ön plan çocuk koşusunun KENDİ defteri. Ana koşunun defteri gateway'de
    // açılır; çocuk olayları ana SSE'ye sızmadığı için (bkz. dosya başı) defter
    // de yoktu. Kimlik zinciri çocuk isteğinden gelir: aynı taskId/kök, parent
    // = üst koşu, attempt = 1. Defter "en iyi çaba"dır: yazma hatası çocuğu
    // DÜŞÜRMEZ (fırlatmaz). Kimlik yoksa (run_id boş) defter açılmaz.
    const childLedger = childRequest.run_id
      ? runEvents.createLedger({
        root: String(request.workspace || ''),
        chatId: childRequest.chat_id,
        runId: childRequest.run_id,
        taskId: childRequest.task_id,
        rootRunId: childRequest.root_run_id,
        parentRunId: childRequest.parent_run_id,
        attempt: childRequest.attempt,
      })
      : null;
    const childEmit = (ev, payload) => {
      if (childLedger) {
        try { childLedger.emit(ev, payload); } catch { /* defter en iyi çaba */ }
      }
      if (ev === 'done') state.done = payload || {};
      else if (ev === 'error') state.err = String((payload && payload.message) || state.err || '');
      else if (ev === 'usage') {
        // Maliyet dürüst kalsın: çocuğun token/USD kullanımı ANA koşunun
        // muhasebesine işlenir (kendi `emit`i ana akışa karışmaz).
        try { accountUsage(payload); } catch { /* yoksay */ }
      }
    };
    // FAIL-CLOSED: ön plan koşusunda `workspace:"worktree"` HENÜZ sağlanmıyor.
    // İstek sessizce yok sayılıp çocuk ana dizinde koşturulmaz (A04): görev
    // açık bir hatayla raporlanır, `runAgent` hiç çağrılmaz. Yalıtım gerekiyorsa
    // arka plan (kart) yolu kullanılmalıdır.
    if (String(task.workspace || '').toLowerCase() === 'worktree') {
      return {
        id,
        title: String(task.title || ''),
        agent: String(task.agent || ''),
        state: 'error',
        text: 'Yalıtılmış çalışma alanı (worktree) ön plan koşusunda sağlanamıyor — alt ajan ana dizinde başlatılmadı. Yalıtım gerekiyorsa arka plan modunu kullanın.',
        steps: 0,
        files: [],
        snapshot: '',
      };
    }
    try {
      await runAgent({
        provider, request: childRequest, signal, emit: childEmit, log, resolveAuth,
        steer: null, approve, question, backgrounds, collab: null, browserCall,
        computer, computerEnabled, imageGenEnabled, imageGenConfig,
      });
    } catch (e) {
      state.err = String((e && e.message) || e);
    }
    const done = state.done || {};
    const reason = String(done.reason || '');
    // Bütçe reddi "tamamlandı" sayılmaz: çağrı hiç başlamadı ve rapor metni
    // gerekçeyi taşır. Diğer durumlar eski sözleşmeyi korur.
    const failed = !!state.err || reason === 'error' || reason === 'budget';
    const cancelled = !failed && (reason === 'aborted' || reason === 'dismissed');
    const finalText = String(done.final_text || '').trim();
    const text = finalText
      || (failed ? (state.err || String(done.error || '') || 'alt ajan hata verdi') : '')
      || (cancelled ? 'alt ajan durduruldu' : 'alt ajan metin üretmedi');
    const result = {
      id,
      title: String(task.title || ''),
      agent: String(task.agent || ''),
      state: failed ? 'error' : (cancelled ? 'cancelled' : 'completed'),
      text: text.slice(0, SUBAGENT_REPORT_CHARS),
      steps: Number(done.steps) || 0,
      files: Array.isArray(done.files_changed) ? done.files_changed.slice(0, 40) : [],
      snapshot: String(done.snapshot_id || ''),
    };
    // Oturum yalnız BAŞARILI koşuda kaydedilir: yarım kalmış bir koşuyu
    // sürdürmek modeli yanıltırdı (bağlamda yalnız hata metni olurdu).
    if (result.state === 'completed') {
      sessions.set(id, { task: String(task.task || ''), text: result.text, title: result.title, agent: result.agent, at: Date.now() });
    }
    if (result.files.length) {
      log(`alt ajan (${id}${result.agent ? ' · ' + result.agent : ''}) değiştirdi: ${result.files.slice(0, 6).join(', ')}`);
    }
    return result;
  };

  const results = await parallel(list.map((task, i) => runOne(task, i)), Math.min(SUBAGENT_RUN_MAX, list.length));
  const ok = results.filter((r) => r && r.state === 'completed').length;
  const failed = results.filter((r) => r && r.state === 'error');
  return {
    results,
    sessions,
    display: `alt ajanlar — ${list.length} görev, ${ok} tamam`,
    output: reportText(results, { sessions }),
    // Hepsi düştüyse araç hatası sayılır (model kendi başına devam etsin);
    // bir kısmı düştüyse sonuç geçerlidir, rapor durumu taşır.
    isError: !!list.length && failed.length === list.length,
  };
}

module.exports = {
  SUBAGENT_DEPTH_LIMIT,
  SUBAGENT_RUN_MAX,
  SUBAGENT_REPORT_CHARS,
  SUBAGENT_REPORT_TOTAL,
  SUBAGENT_SESSION_CHARS,
  sessionIdFor,
  attrValue,
  envelope,
  profileModeFor,
  childRequestFor,
  reportText,
  runForeground,
};
