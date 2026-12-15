// reMona — koşu olay defteri (ANA SÜREÇ + RENDERER).
//
// Amaç: SSE akışı GEÇİCİDİR. Bağlantı koparsa, pencere çökerse ya da aynı
// sohbet ikinci bir pencerede açılırsa bugüne kadar olaylar yalnız renderer'ın
// belleğindeki `msg.timeline` dizisinde yaşıyordu; süreç ölürse tur kaybolurdu.
// Bu modül olayları SIRA NUMARALI, KALICI bir deftere yazar ve aynı defterden
// zaman çizelgesini yeniden üretir (reMona `toolCallEvent` + `thread/items/list`
// eşi; masaüstü `item/started` → `item/completed` + `thread/items/list`).
//
// İki yüzey, tek dosya (providers/quota.js kalıbı): ana süreçte `require`,
// renderer'da `<script>`; dosya sistemi yalnız Node tarafında kullanılır.
//
// SÖZLEŞME
//   1. `seq` koşu başına 1'den başlar ve MONOTON artar; aynı seq iki kez
//      yazılmaz. Defter satırı (v2):
//        { v, eventId, runId, rootRunId, parentRunId, taskId, attempt,
//          chatId, seq, at, turn, type, payload }
//      B01 kimlik zinciri: kullanıcı koşusu bir görev zinciri açar
//      (taskId sabit, rootRunId = kendi runId'si, attempt = 1). Ön plan/arka
//      plan çocuk koşuları aynı taskId'yi taşır; rootRunId kökün, parentRunId
//      bir üst koşunun kimliğidir; çocuğun kendi attempt'i 1'dir. Aynı görevin
//      yeni denemesi YENİ runId + attempt = önceki + 1 alır; eski denemenin
//      satırları SİLİNMEZ/DEĞİŞTİRİLMEZ.
//   2. GEÇİCİ tipler (tool_call_delta, tool_call_progress, usage) DİSKE
//      YAZILMAZ: 120 sn'lik bellekte bir kuyrukta tutulur (aynı süreçte
//      yeniden bağlanan pencere için) ve süresi geçince düşer. Gerekçe: son
//      `tool_call` nihai argümanı zaten taşır, `progress` canlıdır, `usage`
//      sayaçtır — hiçbiri zaman çizelgesinde PARÇA üretmez. (`reasoning`
//      BİLEREK kalıcıdır: çizelgede parça üretir; yazılmazsa replay düşünce
//      bloğunu sessizce kaybederdi.)
//
//   2b. GÖRSEL KARELER defterde YOKTUR (base64, kartta 2 kare). Replay kartı
//      görselsiz kurulur; bu bilinçli bir farktır ve kapı bunu ayrıca ölçer.
//   3. Bozuk satır KOŞUYU ÖLDÜRMEZ (ajan JSONL kuralı, migrate.js:149):
//      ayrıştırılamayan satır sayılır ve atlanır.
//   4. Yazma hatası koşuyu düşürmez: defter "en iyi çaba" altyapısıdır.
//   5. Disk tavanı: koşu dosyası MAX_RUN_BYTES'ı aşarsa yazma durur ve tek bir
//      `ledger_overflow` satırı düşer (sessiz büyüme yok).
//   6. TEKRAR: `eventId` kaydın kimliğinden (runId|seq|type|payload) türetilir,
//      rastgele DEĞİLDİR. Aynı satır iki kez teslim edilirse (yeniden gönderim,
//      iki yazıcı, elle kopyalama) `parseLines` ilk kaydı tutar ve `duplicates`
//      sayar; projeksiyon/parça/sayaç/toplam DEĞİŞMEZ. v1 dosyalarında
//      `eventId` yoktur; okurken aynı formülle türetilir. Kimlik alanı
//      olmayan v1 satırları `legacy:true` sayılır: rootRunId = runId,
//      attempt = 1 türetilir ve projeksiyon meta'sında `legacy:true` görünür.
(function (root) {
  'use strict';

  const SCHEMA = 2;
  // v1: kimlik alanları yok. Okurken türetilir; yazarken ASLA v1 üretilmez.
  const LEGACY_SCHEMA = 1;

  // Geçici tipler: diske yazılmaz, bellekte TTL kadar yaşar.
  //
  // `reasoning` BİLEREK KALICIDIR: zaman çizelgesinde bir PARÇA üretir, yani
  // diske yazılmazsa replay kartı düşünce bloğunu sessizce kaybederdi (reMona
  // kümesi buna izin verir çünkü onun projeksiyonu düşünceyi ayrı taşır).
  // `tool_call_delta` yazılmaz çünkü son `tool_call` zaten nihai argümanı
  // taşır; `tool_call_progress` canlıdır; `usage` sayaçtır, parça değildir.
  const TRANSIENT_TYPES = ['tool_call_delta', 'tool_call_progress', 'usage'];
  const TRANSIENT_TTL_MS = 120000;
  const LIVE_TAIL_MAX = 400;

  // Satır tavanı: tek olayın payload'ı aşarsa gövde yerine işaret yazılır.
  // Argüman metni büyük olabilir (write_file gövdesi); canlı zaman çizelgesi
  // argümanı KIRPMAZ, bu yüzden defter de kırpmamalı — aksi hâlde replay
  // kartı canlı karttan farklı olurdu.
  const LINE_CLIP = 262144;
  const LINE_MAX_BYTES = 524288;
  // Koşu dosyası tavanı (aşılırsa yazma durur + tek işaret satırı).
  const MAX_RUN_BYTES = 8 * 1024 * 1024;

  // Renderer'ın çıktı kırpmasıyla AYNI tavan (app.js clipOutput): projeksiyon
  // ile canlı kart aynı metni göstersin diye tek sayı.
  const OUTPUT_CLIP = 20000;
  const OUTPUT_SUFFIX = '\n… (kısaltıldı)';

  function isTransient(type) {
    return TRANSIENT_TYPES.indexOf(String(type || '')) >= 0;
  }

  function clipOutput(s) {
    const str = String(s == null ? '' : s);
    // Kırpma YAPIŞKANDIR: defterdeki değer zaten kırpılmışsa ikinci kez
    // kırpılmaz — yoksa replay kartı canlı karttan farklı metin gösterirdi.
    // Tavanla SINIRLI: sonu işaretle biten uzun bir içerik kırpmayı atlamamalı.
    if (str.endsWith(OUTPUT_SUFFIX) && str.length <= OUTPUT_CLIP + OUTPUT_SUFFIX.length) return str;
    return str.length > OUTPUT_CLIP ? str.slice(0, OUTPUT_CLIP) + OUTPUT_SUFFIX : str;
  }

  function clipText(s, max) {
    const str = String(s == null ? '' : s);
    const lim = max || LINE_CLIP;
    return str.length > lim ? str.slice(0, lim) + '… (kısaltıldı)' : str;
  }

  // ─────────────────────── görev kimliği (B01) ───────────────────────
  //
  // TEK kural: kimlik runId'den TÜRETİLİR, çağıranın her seferinde eksiksiz
  // göndermesine bağlı değildir. Böylece mevcut createLedger çağrıları
  // değişmeden zincir kurulur:
  //   · "run-a"            → kök; taskId "task-run-a", rootRunId "run-a",
  //                          parentRunId "", attempt 1
  //   · "run-a:sub1"       → çocuk; kök "run-a", parent "run-a", aynı taskId
  //   · "run-a:sub1@x1"    → AYNI çocuğun ikinci yürütmesi (tekil runId);
  //                          kök yine "run-a", parent yine "run-a"
  //   · "run-a:sub1:sub2"  → torun; kök "run-a", parent "run-a:sub1"
  // Açık alanlar (opts.taskId/rootRunId/parentRunId/attempt) türetileni EZER:
  // yeniden deneme aynı taskId ile YENİ runId kullanır ve attempt'i çağıran
  // bildirir (önceki denemenin dosyasına dokunulmaz).
  function parentOf(runId) {
    const m = /^(.*):sub\d+(?:@[A-Za-z0-9._-]+)?$/.exec(String(runId || ''));
    return m ? m[1] : '';
  }

  function rootOf(runId) {
    let cur = String(runId || '');
    for (;;) {
      const p = parentOf(cur);
      if (!p) break;
      cur = p;
    }
    return cur;
  }

  function identityOf(opts) {
    const o = opts || {};
    const runId = String(o.runId || '');
    const rootRunId = String(o.rootRunId || rootOf(runId) || runId);
    const parentRunId = String(o.parentRunId || parentOf(runId) || '');
    const taskId = String(o.taskId || ('task-' + (rootRunId || runId || 'kosu')));
    const n = Math.floor(Number(o.attempt) || 1);
    return { taskId, rootRunId, parentRunId, attempt: n > 0 ? n : 1 };
  }

  // eventIdFor — kayıt kimliğinin KARARLI özeti: rastgele değil, sha256.
  // Girdi `at` içermez: aynı olayın farklı zaman damgasıyla yeniden teslimi
  // AYNI kimliği üretir (idempotency bunun üstüne kurulur). Payload kanonik
  // sıralanır: anahtar sırası farkı kimliği değiştirmez.
  function eventIdFor(runId, seq, type, payload) {
    const body = [String(runId || ''), Number(seq) || 0, String(type || ''), JSON.stringify(canon(payload == null ? null : payload))].join('|');
    const d = deps();
    if (d && d.crypto) return d.crypto.createHash('sha256').update(body, 'utf8').digest('hex').slice(0, 24);
    // Node dışında (renderer) parseLines çağrılmaz; yine de boş kimlik
    // bırakmamak için deterministik yedek özet (sha256 DEĞİL, kararlı).
    let h1 = 2166136261; let h2 = 5381;
    for (let i = 0; i < body.length; i += 1) {
      const c = body.charCodeAt(i);
      h1 = ((h1 ^ c) * 16777619) >>> 0;
      h2 = ((h2 * 33) ^ c) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
  }

  // sanitizePayload — deftere yazılacak gövdeyi sınırlar. Gizli/simetrik değil,
  // BOYUT kuralı: base64 görseller atılır (kartta yer kaplar, kurtarmada
  // gerekmez), uzun dizeler kırpılır, derinlik 4'te kesilir.
  function sanitizePayload(payload, depth, key) {
    const d = depth || 0;
    if (payload == null) return payload;
    if (typeof payload === 'string') {
      // Araç ÇIKTISI renderer'ın kırpmasıyla AYNI kuralla saklanır (tek
      // kaynak): canlı kart `clipOutput` ile kırpıyor, replay aynı metni
      // görmeli. Diğer dizeler geniş tavanla (LINE_CLIP) sınırlanır.
      if (key === 'output') return clipOutput(payload);
      return clipText(payload);
    }
    if (typeof payload === 'number' || typeof payload === 'boolean') return payload;
    if (d >= 6) return '[derin]';
    if (Array.isArray(payload)) return payload.slice(0, 200).map((x) => sanitizePayload(x, d + 1, key));
    if (typeof payload !== 'object') return String(payload);
    // Görsel dizisi: base64 taşır — defterde yeri yok, sayısı yeter.
    if (Array.isArray(payload.images) && payload.images.length) {
      const out = Object.assign({}, payload);
      out.images = [];
      out.imagesDropped = payload.images.length;
      return sanitizePayload(out, d + 1);
    }
    const out = {};
    for (const k of Object.keys(payload)) {
      if (k === 'at' || k === 'seq' || k === 'v') continue; // kayıt alanları
      out[k] = sanitizePayload(payload[k], d + 1, k);
    }
    return out;
  }

  // ─────────────────────────── projeksiyon ───────────────────────────
  //
  // reduce(state, ev, opts) — TEK eşleme. Hem canlı akış (renderer) hem
  // defterden yeniden oynatma buradan geçer; iki yol ayrışamaz.
  //
  // state: { parts: [], meta: {} } (mesaj nesnesi de olabilir: `timeline`)
  // ev:    { type, payload }  (SSE olayı ya da defter satırı)
  // opts:  { live:boolean, now:()=>ms } — live'da oturuma özgü zaman damgaları
  //        (startedAt/durationMs/autoOpen) eklenir; bunlar KALICI DEĞİLDİR ve
  //        eşitlik karşılaştırmasından çıkarılır (bkz. stable()).
  function stateParts(state) {
    if (!state) return [];
    if (Array.isArray(state.parts)) return state.parts;
    if (!Array.isArray(state.timeline)) state.timeline = [];
    return state.timeline;
  }

  // ── kart eşleştiricileri ──────────────────────────────────────────────
  // Tek yerden yönetilir: hem canlı akış hem replay aynı kuralı kullanır.
  function findStreaming(parts, j) {
    if (!j || j.index === undefined || j.index === null) return null;
    return parts.find((x) => x.kind === 'tool' && x.streaming && x.tcIndex === j.index) || null;
  }
  function findStreamingById(parts, id) {
    if (!id) return null;
    return parts.find((x) => x.kind === 'tool' && x.streaming && x.id && x.id === id) || null;
  }
  function findById(parts, id) {
    if (!id) return null;
    return parts.find((x) => x.kind === 'tool' && x.id === id) || null;
  }

  // ── C01 · kabul ölçütleri (meta) ──────────────────────────────────────
  // Ölçüt kümesi KOŞU DEFTERİNDE yaşar (ikinci defter yok): `criteria` olayı
  // normalleşmiş seti, `criterion_added` satırları A08 köprüsünü, kullanıcı
  // onayı `criteria_approval` olayı taşır. Projeksiyon bunları `meta`ya alır;
  // böylece canlı akış ve defterden yeniden oynatma AYNI görünümü verir.
  function criteriaMetaOf(j) {
    const p = j && typeof j === 'object' && !Array.isArray(j) ? j : {};
    const rawList = sanitizePayload(Array.isArray(p.criteria) ? p.criteria.slice(0, 200) : []);
    const list = (Array.isArray(rawList) ? rawList : []).map((c) => {
      const x = c && typeof c === 'object' && !Array.isArray(c) ? c : {};
      return {
        criterionId: String(x.criterionId == null ? '' : x.criterionId).slice(0, 120),
        required: x.required === true,
        kind: String(x.kind == null ? '' : x.kind).slice(0, 40),
        testRef: String(x.testRef == null ? '' : x.testRef).slice(0, 300),
        reviewer: String(x.reviewer == null ? '' : x.reviewer).slice(0, 120),
        version: Number.isInteger(Number(x.version)) && Number(x.version) >= 1 ? Number(x.version) : 1,
        text: String(x.text == null ? '' : x.text).slice(0, 400),
      };
    }).filter((c) => c.criterionId);
    return {
      criteriaVersion: String(p.criteriaVersion == null ? '' : p.criteriaVersion).slice(0, 80),
      criteria: list,
      retiredIds: Array.isArray(p.retiredIds) ? p.retiredIds.map((v) => String(v)).slice(0, 200) : [],
      report: p.report && typeof p.report === 'object' && !Array.isArray(p.report)
        ? sanitizePayload(p.report) : null,
    };
  }

  function criteriaApprovalOf(j) {
    const p = j && typeof j === 'object' && !Array.isArray(j) ? j : {};
    const at = p.approvedAt;
    return {
      criteriaVersion: String(p.criteriaVersion == null ? '' : p.criteriaVersion).slice(0, 80),
      approvedBy: String(p.approvedBy == null ? '' : p.approvedBy).slice(0, 120),
      approvedAt: (typeof at === 'number' && Number.isFinite(at)) || typeof at === 'string' ? at : '',
    };
  }

  // ── C02 · kanıt sürümü (meta/projeksiyon) ─────────────────────────────
  // `criteria_scope`: kanıtın bağlandığı kapsamın DOSYA YOLLARI + ortam
  // değerleri + dört özet. İçerik deftere YAZILMAZ (gizli/şişkin veri);
  // rapor güncel özetleri çalışma alanından yeniden hesaplar.
  // `criteria_evidence`: kanıt kaydı + kayıt anındaki durum. Sonraki raporda
  // durum yeniden hesaplanır; defterdeki değer yalnız kayıt anının görünümü.
  function criteriaScopeOf(j) {
    const p = j && typeof j === 'object' && !Array.isArray(j) ? j : {};
    const paths = (v) => (Array.isArray(v) ? v.map((x) => String(x)).filter(Boolean).slice(0, 200) : []);
    return {
      criteriaVersion: String(p.criteriaVersion == null ? '' : p.criteriaVersion).slice(0, 80),
      sourcePaths: paths(p.sourcePaths),
      testPaths: paths(p.testPaths),
      patchPaths: paths(p.patchPaths),
      environment: p.environment && typeof p.environment === 'object' && !Array.isArray(p.environment)
        ? sanitizePayload(p.environment) : {},
      // Çağıranın verdiği özetler (dosya listesi yok): rapor bu boyutu
      // çalışma alanından yeniden hesaplayamaz.
      digests: p.digests && typeof p.digests === 'object' && !Array.isArray(p.digests) ? {
        source: p.digests.source === true,
        patch: p.digests.patch === true,
        environment: p.digests.environment === true,
        test: p.digests.test === true,
      } : { source: false, patch: false, environment: false, test: false },
      sourceHash: String(p.sourceHash == null ? '' : p.sourceHash).slice(0, 200),
      patchHash: String(p.patchHash == null ? '' : p.patchHash).slice(0, 200),
      environmentHash: String(p.environmentHash == null ? '' : p.environmentHash).slice(0, 200),
      testHash: String(p.testHash == null ? '' : p.testHash).slice(0, 200),
    };
  }

  function criteriaEvidenceOf(j) {
    const p = j && typeof j === 'object' && !Array.isArray(j) ? j : {};
    const at = p.recordedAt;
    const num = (v) => (Number.isInteger(Number(v)) && Number(v) >= 0 ? Number(v) : 0);
    const cvRaw = Number(p.criterionVersion);
    // Yokluk KORUNUR: `0`/'' göndermek kaydı "bozuk" gösterirdi. Sürüm
    // verilmediyse null kalır; C01 eşleştirmesi kanıtı zaten tatmin etmez.
    const criterionVersion = Number.isInteger(cvRaw) && cvRaw >= 1 ? cvRaw : null;
    const recordedAt = (typeof at === 'number' && Number.isFinite(at)) || (typeof at === 'string' && at.trim())
      ? at : null;
    return {
      evidenceId: String(p.evidenceId == null ? '' : p.evidenceId).slice(0, 80),
      criterionId: String(p.criterionId == null ? '' : p.criterionId).slice(0, 120),
      criterionVersion,
      result: String(p.result == null ? '' : p.result).slice(0, 20),
      sourceHash: String(p.sourceHash == null ? '' : p.sourceHash).slice(0, 200),
      patchHash: String(p.patchHash == null ? '' : p.patchHash).slice(0, 200),
      environmentHash: String(p.environmentHash == null ? '' : p.environmentHash).slice(0, 200),
      testHash: String(p.testHash == null ? '' : p.testHash).slice(0, 200),
      testsRun: num(p.testsRun),
      parseable: p.parseable === true,
      skipped: p.skipped === true,
      approvedBy: String(p.approvedBy == null ? '' : p.approvedBy).slice(0, 120),
      artifactRef: String(p.artifactRef == null ? '' : p.artifactRef).slice(0, 300),
      recordedAt,
      evidenceStatus: String(p.evidenceStatus == null ? '' : p.evidenceStatus).slice(0, 60),
      staleReasons: Array.isArray(p.staleReasons) ? p.staleReasons.map(String).slice(0, 8) : [],
    };
  }

  function reduce(state, ev, opts) {
    const o = opts || {};
    const now = typeof o.now === 'function' ? o.now : Date.now;
    const live = o.live === true;
    const type = String((ev && ev.type) || '');
    const j = (ev && ev.payload) || {};
    const parts = stateParts(state);
    if (!state.meta) state.meta = {};

    switch (type) {
      case 'reasoning': {
        // Düşünce blokları BİRLEŞTİRİLMEZ (yerli yerinde görünür); ardışık
        // aynı tür tek parçada devam eder.
        const text = String(j.text == null ? '' : j.text);
        if (!text) return false;
        const last = parts[parts.length - 1];
        if (last && last.kind === 'reasoning') { last.text = (last.text || '') + text; return true; }
        const part = { kind: 'reasoning', text };
        if (live) { part.autoOpen = true; part.startedAt = now(); }
        parts.push(part);
        return true;
      }
      case 'assistant_text': {
        const text = String(j.text == null ? '' : j.text);
        if (!text) return false;
        const last = parts[parts.length - 1];
        if (last && last.kind === 'text') { last.text += text; return true; }
        parts.push({ kind: 'text', text });
        return true;
      }
      case 'tool_call': {
        const argText = typeof j.arguments === 'string' ? j.arguments
          : (j.arguments && typeof j.arguments === 'object' ? JSON.stringify(j.arguments) : '');
        // Eşleştirme sırası RENDERER ile aynı olmak zorunda: önce AKIŞTAKİ
        // (henüz sonuçlanmamış) aynı indeksli kart, sonra akan aynı id.
        let item = findStreaming(parts, j);
        if (!item) item = findStreamingById(parts, j.id);
        if (!item && !live) item = findById(parts, j.id);
        if (item) {
          item.id = j.id || item.id;
          item.name = j.name || item.name;
          if (live ? !!argText : true) item.args = argText || j.arguments;
          item.status = 'running';
          item.streaming = false;
          return true;
        }
        parts.push({
          kind: 'tool', id: j.id || '', tcIndex: j.index, name: j.name || '',
          args: argText || j.arguments, status: 'running', output: '',
          ...(live ? { startedAt: now() } : {}),
        });
        return true;
      }
      case 'tool_call_delta': {
        // Yalnız CANLI: model çağrıyı yazarken kart parça parça büyür. Defterde
        // bu tip yoktur (geçici) — projeksiyon bu dalı hiç görmez.
        // Kimlik varsa ÖNCE kimlik: köprü indeksi her model turunda 0'dan
        // başlatır, indeks eşleşmesi yeni çağrının parçalarını eski karta
        // ekleyebiliyordu (write argümanları önceki aracın özetine sızıyordu).
        let item = findById(parts, j.id);
        if (!item) item = findStreaming(parts, j);
        if (!item) {
          item = {
            kind: 'tool', tcIndex: j.index, id: j.id || '', name: j.name || '',
            args: '', status: 'streaming', streaming: true, output: '',
            ...(live ? { startedAt: now() } : {}),
          };
          parts.push(item);
        }
        if (j.id && !item.id) item.id = j.id;
        if (j.name) item.name = j.name;
        if (j.args) item.args += j.args;
        return true;
      }
      case 'tool_result': {
        let item = j.id ? parts.find((x) => x.kind === 'tool' && x.id === j.id) : null;
        if (!item) {
          // Kimliksiz sonuç (eski kayıt): son çalışan/akan kartla eşleşir.
          const pool = parts.filter((x) => x.kind === 'tool' && (x.status === 'running' || x.streaming));
          item = pool[pool.length - 1] || null;
        }
        if (!item) {
          item = { kind: 'tool', id: j.id || '', name: j.name || '', args: '', status: 'running', output: '' };
          parts.push(item);
        }
        item.status = j.is_error ? 'err' : 'ok';
        item.streaming = false;
        item.display = j.display || '';
        item.output = clipOutput(j.output || '');
        if (item.startedAt) {
          if (live) { item.durationMs = Math.max(0, now() - item.startedAt); delete item.startedAt; }
          else delete item.startedAt;
        }
        if (j.outputFile) item.outputFile = String(j.outputFile);
        // B02 yapılandırılmış test sonucu: defterden yeniden kurulan koşularda
        // da kalsın (B06 kartı yenilemeden sonra da kanıtı gösterebilsin).
        if (j.testResult && typeof j.testResult === 'object') item.testResult = j.testResult;
        if (j.app && j.app.resourceUri) item.app = j.app;
        if (Array.isArray(j.images) && j.images.length) item.images = j.images.slice(0, 2);
        if (j.imagesDropped && !item.images) item.imagesDropped = Number(j.imagesDropped) || 0;
        return true;
      }
      case 'tool_batch': {
        const ids = Array.isArray(j.toolCallIds) ? j.toolCallIds.map(String) : [];
        const successCount = Math.max(0, Number(j.successCount) || 0);
        const errorCount = Math.max(0, Number(j.errorCount) || 0);
        if (ids.length) {
          const idSet = new Set(ids);
          for (const it of parts) {
            if (it.kind === 'tool' && idSet.has(String(it.id || ''))) {
              it.batch = { total: ids.length, successCount, errorCount };
            }
          }
        }
        // Tek çağrılı turda özet gürültüdür: yalnız çoklu çağrıda basılır.
        if (ids.length >= 2) {
          const sig = ids.join(',');
          const seen = parts.some((p) => p.kind === 'batch' && (p.ids || []).join(',') === sig);
          if (!seen) parts.push({ kind: 'batch', ids, successCount, errorCount });
        }
        return true;
      }
      case 'subagents': {
        state.meta.subagentSpecs = Array.isArray(j.tasks) ? j.tasks : [];
        return true;
      }
      case 'error': {
        state.meta.error = state.meta.error || String(j.message || j.error || 'hata');
        if (j.service_down) state.meta.serviceDown = true;
        return true;
      }
      case 'done': {
        state.meta.done = {
          reason: String(j.reason || ''),
          steps: Number(j.steps) || 0,
          toolCalls: Number(j.tool_calls) || 0,
          durationMs: Number(j.duration_ms) || 0,
        };
        return true;
      }
      case 'cost': {
        // C05 — maliyet meta'sı: birikimli toplam + son çağrının DELTASI
        // (`call`: requestId, sağlayıcı kimliği, price_version, önbellek).
        // Defter satırı böylece çağrı düzeyinde kimliklidir (G-16).
        state.meta.cost = j;
        if (j && j.call && typeof j.call === 'object') {
          if (!Array.isArray(state.meta.costCalls)) state.meta.costCalls = [];
          state.meta.costCalls.push({
            requestId: String(j.call.requestId || ''),
            provider_request_id: String(j.call.provider_request_id || ''),
            price_version: j.call.price_version || null,
            priced: j.call.priced === true,
            usd: j.call.usd == null ? null : Number(j.call.usd),
            status: String(j.call.status || ''),
          });
          if (state.meta.costCalls.length > 500) state.meta.costCalls.splice(0, state.meta.costCalls.length - 500);
        }
        return true;
      }
      case 'compaction': {
        state.meta.compaction = j;
        return true;
      }
      // C01 — kabul ölçütleri. `criteria`: normalleşmiş küme + özet;
      // `criteria_approval`: küme sürümüne bağlı onay kaydı (eski sürümün
      // onayı raporda geçersiz görünür). `criterion_added`: A08 köprüsü için
      // madde satırları (set zaten `criteria` olayında; bu satırlar defterden
      // durum makinesine beslenebilsin).
      case 'criteria': {
        state.meta.criteria = criteriaMetaOf(j);
        return true;
      }
      case 'criteria_approval': {
        state.meta.criteriaApproval = criteriaApprovalOf(j);
        return true;
      }
      case 'criterion_added': {
        if (!Array.isArray(state.meta.criteriaEvents)) state.meta.criteriaEvents = [];
        if (state.meta.criteriaEvents.length < 200) {
          const p = j && typeof j === 'object' && !Array.isArray(j) ? j : {};
          state.meta.criteriaEvents.push({
            criterionId: String(p.criterionId == null ? '' : p.criterionId).slice(0, 120),
            required: p.required === true,
            kind: String(p.kind == null ? '' : p.kind).slice(0, 40),
            testRef: String(p.testRef == null ? '' : p.testRef).slice(0, 300),
            reviewer: String(p.reviewer == null ? '' : p.reviewer).slice(0, 120),
            version: Number.isInteger(Number(p.version)) && Number(p.version) >= 1 ? Number(p.version) : 1,
          });
        }
        return true;
      }
      // C02 — kanıt kapsamı ve kanıt kayıtları. Projeksiyon ham kayıtları
      // taşır; güncel kapsamla karşılaştırma okuma yüzeyinde (CLI/rapor)
      // `providers/evidence.js` ile yapılır. Aynı ölçüt için son kanıt kazanır.
      case 'criteria_scope': {
        state.meta.criteriaScope = criteriaScopeOf(j);
        return true;
      }
      case 'criteria_evidence': {
        if (!Array.isArray(state.meta.criteriaEvidence)) state.meta.criteriaEvidence = [];
        const rec = criteriaEvidenceOf(j);
        if (!rec.criterionId) return false;
        const at = state.meta.criteriaEvidence.findIndex((x) => x.criterionId === rec.criterionId);
        if (at >= 0) state.meta.criteriaEvidence[at] = rec;
        else if (state.meta.criteriaEvidence.length < 200) state.meta.criteriaEvidence.push(rec);
        return true;
      }
      // step / retry / sources / steer / collab* / fs_changed / guardian* /
      // background_done: zaman çizelgesinde PARÇA üretmez (ilerleme, uyarı ya
      // da panel durumu). Projeksiyon bunları yalnız sayaç olarak taşır.
      default:
        return false;
    }
  }

  function freshState() {
    return { parts: [], meta: {} };
  }

  // project(events) → { parts, meta }. Girdi: { type, payload } listesi
  // (defter satırları da olur: satır.type/satır.payload aynı adları taşır).
  // B01: kimliksiz (v1) satır görüldüyse meta.legacy=true işaretlenir —
  // v2 kayıtlarda bu alan YOKTUR, böylece canlı projeksiyonla eşitlik korunur.
  function project(events, opts) {
    const st = freshState();
    const list = Array.isArray(events) ? events : [];
    let legacy = false;
    for (const ev of list) {
      if (!ev) continue;
      if (ev.legacy === true) legacy = true;
      const type = ev.type || (ev.record && ev.record.type);
      if (!type) continue;
      const payload = ev.payload !== undefined ? ev.payload : (ev.record && ev.record.payload);
      reduce(st, { type, payload }, opts);
    }
    if (legacy) st.meta.legacy = true;
    return { parts: st.parts, meta: st.meta };
  }

  // stable() — eşitlik karşılaştırması için oturuma özgü damgaları atar.
  // Gerekçe: canlı kartın startedAt/durationMs değerleri duvar saatinden gelir;
  // defterden gelen projeksiyonda bunlar yoktur. YAPI aynı olmak zorundadır.
  // canon — DERİN ve kararlı biçim: anahtar sırası karşılaştırmayı etkilemez,
  // iç içe nesneler (batch, app) olduğu gibi korunur. `JSON.stringify`'ın dizi
  // replacer'ı iç içe nesneleri kırpardı (batch → {}), bu yüzden elle kurulur.
  function canon(v) {
    if (v == null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(canon);
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = canon(v[k]);
    return out;
  }

  const SESSION_KEYS = ['startedAt', 'durationMs', 'autoOpen', 'uiOpen'];
  function stable(parts) {
    const list = Array.isArray(parts) ? parts : [];
    return list.map((p) => {
      const out = {};
      for (const k of Object.keys(p)) {
        if (SESSION_KEYS.indexOf(k) >= 0) continue;
        out[k] = p[k];
      }
      return canon(out);
    });
  }

  // ─────────────────────── defter (yalnız Node) ───────────────────────
  let nodeDeps = null;
  function deps() {
    if (nodeDeps) return nodeDeps;
    if (typeof require !== 'function') return null;
    try {
      nodeDeps = { fs: require('node:fs'), path: require('node:path'), crypto: require('node:crypto') };
    } catch { nodeDeps = null; }
    return nodeDeps;
  }

  function runsDir(workspaceRoot) {
    const d = deps();
    if (!d || !workspaceRoot) return '';
    return d.path.join(String(workspaceRoot), '.remona', 'runs');
  }

  function safeName(s) {
    return String(s || '').replace(/[^\w.@-]+/g, '_').slice(0, 80) || '_';
  }

  function runFile(workspaceRoot, chatId, runId) {
    const dir = runsDir(workspaceRoot);
    if (!dir) return '';
    const d = deps();
    return d.path.join(dir, safeName(chatId || 'genel'), safeName(runId || 'kosu') + '.jsonl');
  }

  // createLedger — koşu başına tek yazıcı (ana süreç). Dönen `emit` çağrısı
  // KALICI tipleri diske yazar, geçici tipleri bellek kuyruğuna koyar.
  function createLedger(opts) {
    const o = opts || {};
    const now = typeof o.now === 'function' ? o.now : Date.now;
    const workspaceRoot = String(o.root || '');
    const chatId = String(o.chatId || '');
    const runId = String(o.runId || '');
    const turn = Number(o.turn) || 0;
    const file = o.file ? String(o.file) : runFile(workspaceRoot, chatId, runId);
    const d = deps();
    // Kimlik zinciri: runId'den türetilir; açık alanlar ezebilir (deneme).
    const identity = identityOf({
      runId,
      taskId: o.taskId,
      rootRunId: o.rootRunId,
      parentRunId: o.parentRunId,
      attempt: o.attempt,
    });
    const stats = { written: 0, skippedTransient: 0, errors: 0, bytes: 0, overflow: false, skippedCorrupt: 0 };
    const live = []; // geçici kuyruk: { at, record }
    let seq = 0;
    let opened = false;
    let dead = !file || !d;

    // makeRecord — satır kimliği TEK yerde kurulur: v, eventId, kimlik zinciri
    // ve sanitize edilmiş gövde. `seq` çağrıldığı andaki numaradır; eventId
    // bu numaraya bağlıdır (yeniden teslimde aynı kimlik).
    function makeRecord(seqNo, t, type, body) {
      const clean = sanitizePayload(body);
      const kind = String(type);
      return {
        v: SCHEMA,
        eventId: eventIdFor(runId, seqNo, kind, clean),
        runId,
        rootRunId: identity.rootRunId,
        parentRunId: identity.parentRunId,
        taskId: identity.taskId,
        attempt: identity.attempt,
        chatId,
        seq: seqNo,
        at: t,
        turn,
        type: kind,
        payload: clean,
      };
    }

    function dropExpired(t) {
      const cutoff = t - TRANSIENT_TTL_MS;
      while (live.length && live[0].at < cutoff) live.shift();
    }

    function ensureDir() {
      if (!dead && !opened) {
        try { d.fs.mkdirSync(d.path.dirname(file), { recursive: true }); opened = true; } catch { dead = true; stats.errors++; }
      }
      return !dead;
    }

    function emit(type, payload) {
      const t = now();
      let record = null;
      try {
        if (isTransient(type)) {
          // Diske DEĞİL: aynı süreçte yeniden bağlanan pencere okuyabilsin.
          seq += 1;
          record = makeRecord(seq, t, type, payload);
          live.push({ at: t, record });
          if (live.length > LIVE_TAIL_MAX) live.shift();
          dropExpired(t);
          stats.skippedTransient += 1;
          return record;
        }
        seq += 1;
        record = makeRecord(seq, t, type, payload);
        if (!ensureDir()) return record;
        let line = JSON.stringify(record) + '\n';
        let buf = Buffer.from(line, 'utf8');
        if (buf.length > LINE_MAX_BYTES) {
          // Tek olay satır tavanını aşarsa gövde yerine işaret yazılır.
          record = makeRecord(seq, t, type, { truncated: true, note: 'olay gövdesi satır tavanını aştı' });
          line = JSON.stringify(record) + '\n';
          buf = Buffer.from(line, 'utf8');
        }
        if (stats.bytes + buf.length > MAX_RUN_BYTES) {
          if (!stats.overflow) {
            stats.overflow = true;
            const mark = makeRecord(seq + 1, t, 'ledger_overflow', { maxBytes: MAX_RUN_BYTES });
            try { d.fs.appendFileSync(file, JSON.stringify(mark) + '\n'); } catch { stats.errors++; }
          }
          return record;
        }
        d.fs.appendFileSync(file, buf);
        stats.written += 1;
        stats.bytes += buf.length;
        return record;
      } catch {
        stats.errors += 1;
        return record;
      }
    }

    // liveTail — bu süreçte yaşayan geçici olaylar (120 sn içinde olanlar).
    function liveTail() {
      dropExpired(now());
      return live.map((x) => x.record);
    }

    return {
      emit, liveTail, file, stats, runId, chatId, nextSeq: () => seq + 1,
      taskId: identity.taskId, rootRunId: identity.rootRunId,
      parentRunId: identity.parentRunId, attempt: identity.attempt,
    };
  }

  // normalizeRecord — okunan satırı okur tarafında TAMAMLANMIŞ kayda çevirir.
  // v2 alanları varsa aynen korunur; v1 (kimliksiz) satırda rootRunId =
  // runId, parentRunId = runId'nin :sub eki (varsa), attempt = 1 türetilir ve
  // `legacy:true` işaretlenir. eventId her iki sürümde de kayıt kimliğinden
  // hesaplanır (v1'de dosyada yoktur).
  function normalizeRecord(obj) {
    const runId = String(obj.runId || '');
    const seq = Number(obj.seq) || 0;
    const type = String(obj.type || '');
    const hasChain = !!obj.taskId && !!obj.rootRunId;
    const id = identityOf({
      runId,
      taskId: obj.taskId,
      rootRunId: obj.rootRunId,
      parentRunId: obj.parentRunId,
      attempt: obj.attempt,
    });
    const eventId = String(obj.eventId || '') || eventIdFor(runId, seq, type, obj.payload);
    return Object.assign({}, obj, {
      eventId,
      rootRunId: id.rootRunId,
      parentRunId: id.parentRunId,
      taskId: id.taskId,
      attempt: id.attempt,
      legacy: !hasChain,
    });
  }

  // parseLines — JSONL ayrıştırıcısı: bozuk satır SAYILIR, koşu ölmez.
  // B01: sıralama `seq`'ten, sonra aynı `eventId`'li satırlar TEK kayda iner
  // (ilk kazanır). Böylece aynı dosya iki kez teslim edilse bile parça,
  // sayaç ve toplam değişmez; `duplicates` kaç satırın atıldığını söyler.
  function parseLines(text) {
    const events = [];
    let skipped = 0;
    const lines = String(text == null ? '' : text).split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      let obj = null;
      try { obj = JSON.parse(line); } catch { skipped += 1; continue; }
      if (!obj || typeof obj !== 'object' || !obj.type) { skipped += 1; continue; }
      events.push(normalizeRecord(obj));
    }
    // Sıra numarası bozulmuşsa (elle düzenleme, iki yazıcı) sırala: projeksiyon
    // olay SIRASINA bağlıdır, dosya sırasına değil.
    events.sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0));
    const seen = new Set();
    const unique = [];
    let duplicates = 0;
    let legacy = false;
    for (const ev of events) {
      if (seen.has(ev.eventId)) { duplicates += 1; continue; }
      seen.add(ev.eventId);
      if (ev.legacy === true) legacy = true;
      unique.push(ev);
    }
    return { events: unique, skippedLines: skipped, duplicates, legacy };
  }

  function replay(opts) {
    const o = opts || {};
    const d = deps();
    const file = o.file ? String(o.file) : runFile(o.root, o.chatId, o.runId);
    if (!d || !file) return { events: [], skippedLines: 0, file: '' };
    try {
      const text = d.fs.readFileSync(file, 'utf8');
      return Object.assign(parseLines(text), { file });
    } catch {
      return { events: [], skippedLines: 0, file, missing: true };
    }
  }

  // stepsOf — SIRALI adım listesi (B01 okuma yüzeyi). Sıra `seq`'tir; adım
  // numarası yalnız GÖRÜNTÜLEME içindir (defterdeki seq YENİDEN NUMARALANMAZ).
  // `turn` satırdan aynen taşınır: aynı araç farklı turlarda ayrı adımdır.
  function stepsOf(events) {
    const out = [];
    const byId = new Map();
    for (const ev of Array.isArray(events) ? events : []) {
      if (!ev) continue;
      const p = ev.payload || {};
      if (ev.type === 'tool_call') {
        const id = String(p.id || '');
        if (id && byId.has(id)) {
          if (p.name) byId.get(id).tool = String(p.name);
          continue;
        }
        const step = {
          step: out.length + 1,
          seq: Number(ev.seq) || 0,
          turn: Number(ev.turn) || 0,
          id,
          tool: String(p.name || ''),
        };
        out.push(step);
        if (id) byId.set(id, step);
        continue;
      }
      if (ev.type === 'tool_result') {
        const id = String(p.id || '');
        let step = id ? byId.get(id) : null;
        if (!step) {
          step = {
            step: out.length + 1,
            seq: Number(ev.seq) || 0,
            turn: Number(ev.turn) || 0,
            id,
            tool: String(p.name || ''),
          };
          out.push(step);
          if (id) byId.set(id, step);
        }
        step.status = p.is_error ? 'error' : 'ok';
        if (!step.tool && p.name) step.tool = String(p.name);
        // Aynı `id` bir sonraki turda YENİDEN kullanılabilir (bazı uçlar
        // `call_1`i her turda tekrar eder): sonuç geldikten sonra kimliği
        // bırak, sonraki çağrı kendi adımını açsın. Sonuç gelmeden gelen
        // tekrar çağrı ise aynı adımı günceller (üstteki byId dalı).
        if (id) byId.delete(id);
      }
    }
    return out;
  }

  // stateOf — defterden OKUNAN durum. A08 durum makinesi BAĞLANMADI (o iş
  // B07'nin); burada yalnız `done.reason`ın belgelenmiş eşlemesi yapılır
  // (docs/GOREV-DURUMLARI.md §7). Bilinmeyen sebep 'unknown' kalır: serbest
  // metin başarı ÜRETMEZ. `done` yoksa koşu açık/kesilmiş demektir ('open').
  function stateOf(events) {
    let done = null;
    for (const ev of Array.isArray(events) ? events : []) {
      if (ev && ev.type === 'done') done = ev.payload || {};
    }
    if (!done) return { state: 'open', reason: '' };
    const reason = String(done.reason || '');
    let state = 'unknown';
    if (reason === 'finished' || reason === 'subagents' || reason === 'review_empty') state = 'in_review';
    else if (reason === 'max_steps') state = 'partial';
    else if (reason === 'budget' || reason === 'blocked') state = 'blocked';
    else if (reason === 'dismissed' || reason === 'aborted') state = 'cancelled';
    else if (reason === 'error') state = 'failed';
    return { state, reason };
  }

  // describeRun — masaüstü ve CLI'nin AYNI okuma özeti. Girdi: defter satırları
  // (parseLines/replay çıktısı). Kimlik zinciri ilk satırdan okunur; v1
  // dosyada `legacy:true` görünür.
  function describeRun(events, opts) {
    const list = Array.isArray(events) ? events : [];
    const o = opts || {};
    const first = list[0] || null;
    const runId = first ? String(first.runId || '') : '';
    const id = identityOf({
      runId,
      taskId: first && first.taskId,
      rootRunId: first && first.rootRunId,
      parentRunId: first && first.parentRunId,
      attempt: first && first.attempt,
    });
    let legacy = false;
    let done = null;
    let cost = null;
    let error = '';
    let criteria = null;
    let criteriaApproval = null;
    const criteriaEvidence = [];
    for (const ev of list) {
      if (!ev) continue;
      // legacy: parseLines işaretler; ham (normalize edilmemiş) v1 nesnesinde
      // kimlik alanlarının yokluğundan anlaşılır.
      if (ev.legacy === true || (ev.taskId === undefined && ev.rootRunId === undefined)) legacy = true;
      if (ev.type === 'done') done = ev.payload || {};
      else if (ev.type === 'cost') cost = ev.payload || {};
      else if (ev.type === 'criteria') criteria = ev.payload || null;
      else if (ev.type === 'criteria_approval') criteriaApproval = ev.payload || null;
      else if (ev.type === 'criteria_evidence') criteriaEvidence.push(ev.payload || {});
      else if (ev.type === 'error' && !error) {
        const p = ev.payload || {};
        error = String(p.message || p.error || 'hata');
      }
    }
    const st = stateOf(list);
    const steps = stepsOf(list);
    // Çağıran projeksiyonu zaten kurduysa (replayProject) ikinci kez kurma.
    const proj = o.project || project(list);
    return {
      runId,
      chatId: first ? String(first.chatId || '') : '',
      taskId: id.taskId,
      rootRunId: id.rootRunId,
      parentRunId: id.parentRunId,
      attempt: id.attempt,
      legacy,
      state: st.state,
      reason: st.reason,
      events: list.length,
      steps,
      parts: proj.parts.length,
      tools: proj.parts.filter((p) => p && p.kind === 'tool').length,
      done,
      cost,
      // C01/C02 — masaüstü, CLI ve ağ geçidi AYNI özeti okur. Ayrıntılı rapor
      // (kanıt durumları) projeksiyon meta'sındaki normalleşmiş setten
      // `providers/criteria.js` ile üretilir; burada kimlik + onay + kanıt
      // durumu özeti var. `evidence` kayıt ANINDAKİ durumu taşır; güncel
      // kapsamla yeniden hesaplama okuma yüzeyinin işidir.
      criteria: criteriaSummaryOf(criteria, criteriaApproval, criteriaEvidence),
      criteriaApproval: criteriaApproval || null,
      error: error || String(proj.meta.error || ''),
    };
  }

  // criteriaSummaryOf — koşu özetine giren dar görünüm. Onayın geçerliliği
  // ÇEKİRDEK kuraldır: onay yalnız AYNI `criteriaVersion`a bağlıysa geçerli.
  // (Ayrıntılı kanıt raporu providers/criteria.js `report` fonksiyonundadır.)
  function criteriaSummaryOf(criteria, approval, evidence) {
    if (!criteria || typeof criteria !== 'object' || Array.isArray(criteria)) return null;
    const list = Array.isArray(criteria.criteria) ? criteria.criteria : [];
    const criteriaVersion = String(criteria.criteriaVersion == null ? '' : criteria.criteriaVersion);
    let required = 0;
    for (const c of list) if (c && c.required === true) required += 1;
    let app = null;
    if (approval && typeof approval === 'object' && !Array.isArray(approval)) {
      const av = String(approval.criteriaVersion == null ? '' : approval.criteriaVersion);
      const valid = !!criteriaVersion && av === criteriaVersion;
      app = {
        criteriaVersion: av,
        approvedBy: String(approval.approvedBy == null ? '' : approval.approvedBy),
        approvedAt: approval.approvedAt,
        valid,
        reason: valid ? 'ok' : 'criteria_changed',
      };
    }
    return {
      criteriaVersion,
      total: list.length,
      required,
      optional: list.length - required,
      retiredIds: Array.isArray(criteria.retiredIds) ? criteria.retiredIds.map(String) : [],
      approval: app,
      report: criteria.report && typeof criteria.report === 'object' && !Array.isArray(criteria.report)
        ? criteria.report : null,
      // C02 — ölçüt başına kanıt durumu (kayıt anındaki görünüm).
      evidence: evidenceSummaryOf(evidence),
      // Zorunlu madde yoksa kabul YOKTUR; özet bunu açıkça taşır.
      criteriaMissing: required === 0,
    };
  }

  // evidenceSummaryOf — ölçüt başına son kanıt; `valid | stale:<neden> |
  // missing` sözlüğüyle sayılar. Eksik ölçütler burada LİSTELENMEZ: hangi
  // ölçütlerin kümede olduğunu `criteria` listesi bilir.
  function evidenceSummaryOf(evidence) {
    const list = Array.isArray(evidence) ? evidence : [];
    const byId = new Map();
    for (const raw of list) {
      const rec = criteriaEvidenceOf(raw);
      if (!rec.criterionId) continue;
      byId.set(rec.criterionId, rec);
    }
    const items = [];
    let valid = 0;
    let stale = 0;
    for (const rec of byId.values()) {
      const status = rec.evidenceStatus || 'valid';
      const text = status === 'valid' ? 'valid'
        : status === 'missing' ? 'missing'
          : status.indexOf('stale') === 0
            ? 'stale:' + (rec.staleReasons.length ? rec.staleReasons.join('+') : status.replace(/^stale[-:]/, ''))
            : 'stale:unknown';
      if (text === 'valid') valid += 1;
      else stale += 1;
      items.push({
        criterionId: rec.criterionId,
        evidenceId: rec.evidenceId,
        result: rec.result,
        artifactRef: rec.artifactRef,
        status: text,
        reasons: rec.staleReasons,
      });
    }
    items.sort((a, b) => (a.criterionId < b.criterionId ? -1 : a.criterionId > b.criterionId ? 1 : 0));
    return { total: items.length, valid, stale, items };
  }

  // replayProject — defterden doğrudan zaman çizelgesi + okuma özeti.
  function replayProject(opts) {
    const r = replay(opts);
    const proj = project(r.events);
    const run = describeRun(r.events, { project: proj });
    return {
      parts: proj.parts,
      meta: proj.meta,
      skippedLines: r.skippedLines,
      duplicates: r.duplicates || 0,
      legacy: r.legacy === true,
      events: r.events.length,
      file: r.file,
      missing: r.missing === true,
      run,
      steps: run.steps,
    };
  }

  // headOfFile — liste için dosyanın İLK geçerli satırından kimlik okur.
  // Tüm dosyayı ayrıştırmak pahalıdır (8 MB × onlarca koşu); liste yalnız
  // kimlik ve boyut ister. Okunamazsa kimlik dosya adından türetilir.
  function headOfFile(file, fallbackChat) {
    const d = deps();
    if (!d) return null;
    const parseOne = (line) => {
      try {
        const obj = JSON.parse(String(line || '').trim());
        if (obj && typeof obj === 'object' && obj.type) return obj;
      } catch { /* kesik satır */ }
      return null;
    };
    let obj = null;
    let text = '';
    try {
      const fd = d.fs.openSync(file, 'r');
      try {
        const buf = Buffer.alloc(65536);
        const n = d.fs.readSync(fd, buf, 0, buf.length, 0);
        text = buf.slice(0, n).toString('utf8');
      } finally {
        try { d.fs.closeSync(fd); } catch { /* yoksay */ }
      }
      obj = parseOne(text.split(/\r?\n/).find((l) => l.trim()));
      // İlk satır 64 KB'tan uzun/kirli olabilir (satır tavanı 512 KB): seyrek
      // durumda dosyanın tamamında ilk ÇÖZÜLEBİLEN satırı ara. Kimlik her
      // satırda olduğu için bu, kimliği dosya adından uydurmaktan doğrudur.
      if (!obj) {
        for (const line of d.fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
          obj = parseOne(line);
          if (obj) break;
        }
      }
    } catch { return null; }
    if (!obj) return null;
    const id = identityOf({
      runId: obj.runId,
      taskId: obj.taskId,
      rootRunId: obj.rootRunId,
      parentRunId: obj.parentRunId,
      attempt: obj.attempt,
    });
    return {
      runId: String(obj.runId || ''),
      chatId: String(obj.chatId || fallbackChat || ''),
      v: Number(obj.v) || LEGACY_SCHEMA,
      legacy: !obj.taskId || !obj.rootRunId,
      ...id,
    };
  }

  // runFiles — yalnız dosya adı/boyut/tarih (kimlik OKUMADAN). Liste için
  // kimlik `headOfFile`dan gelir; `pruneRuns` gibi yalnız disk tavanıyla
  // ilgilenen çağıranlar 64 KB baş okuması yapmaz.
  function runFiles(workspaceRoot, chatId) {
    const d = deps();
    if (!d) return [];
    const dir = d.path.join(runsDir(workspaceRoot), safeName(chatId || 'genel'));
    try {
      return d.fs.readdirSync(dir)
        .filter((n) => n.endsWith('.jsonl'))
        .map((n) => {
          const full = d.path.join(dir, n);
          let size = 0; let mtime = 0;
          try { const st = d.fs.statSync(full); size = st.size; mtime = st.mtimeMs; } catch { /* yoksay */ }
          return { runId: n.replace(/\.jsonl$/, ''), file: full, size, mtime };
        })
        .sort((a, b) => b.mtime - a.mtime);
    } catch { return []; }
  }

  function listRuns(workspaceRoot, chatId) {
    const d = deps();
    if (!d) return [];
    return runFiles(workspaceRoot, chatId).map((base) => {
      const head = headOfFile(base.file, String(chatId || 'genel'));
      // v1/kimliksiz dosyada kimlik yine TÜRETİLİR: okuyucu tek kural görür.
      const id = head || {
        ...identityOf({ runId: base.runId }),
        runId: base.runId,
        chatId: String(chatId || 'genel'),
        v: LEGACY_SCHEMA,
        legacy: null,
      };
      return {
        // runId: KAYITTAN okunan mantıksal kimlik (çocuk koşularda `:sub1@tag`
        // taşır); fileId: dosya adı (güvenli ad). İkisi de `findRun` ile
        // aranabilir — kullanıcı hangisini görürse onu yazabilir.
        runId: id.runId || base.runId,
        fileId: base.runId,
        chatId: id.chatId,
        file: base.file,
        size: base.size,
        mtime: base.mtime,
        taskId: id.taskId,
        rootRunId: id.rootRunId,
        parentRunId: id.parentRunId,
        attempt: id.attempt,
        v: id.v,
        legacy: id.legacy,
      };
    });
  }

  // listWorkspaceRuns — CLI için ÇALIŞMA ALANI genelinde liste (sohbet
  // klasörlerinin tamamı). Masaüstü CLI'da "chat" kavramı yoktur; her satır
  // kendi chatId'sini yazar. Aynı runId iki sohbette olabilir: `findRun` en
  // yenisini seçer, şüphede kalmamak için `--chat`/konumsal sohbet verilebilir.
  function listWorkspaceRuns(workspaceRoot) {
    const d = deps();
    if (!d) return [];
    const base = runsDir(workspaceRoot);
    let dirs = [];
    try {
      dirs = d.fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch { return []; }
    const out = [];
    for (const dirName of dirs) {
      for (const r of listRuns(workspaceRoot, dirName)) out.push(r);
    }
    return out.sort((a, b) => b.mtime - a.mtime);
  }

  // findRun — runId'den dosya bulur. Sohbet verilirse o klasör; verilmezse
  // tüm çalışma alanı taranır ve en yeni kopya döner (silme/taşıma yok).
  function findRun(workspaceRoot, runId, chatId) {
    const want = String(runId || '');
    if (!want) return null;
    const pool = chatId ? listRuns(workspaceRoot, chatId) : listWorkspaceRuns(workspaceRoot);
    const hits = pool.filter((r) => r.runId === want || r.fileId === want);
    if (!hits.length) return null;
    hits.sort((a, b) => b.mtime - a.mtime);
    return hits[0];
  }

  // pruneRuns — sohbet başına en yeni `keep` koşu kalır (disk tavanı).
  function pruneRuns(workspaceRoot, chatId, keep) {
    const n = Math.max(1, Number(keep) || 40);
    const runs = runFiles(workspaceRoot, chatId);
    let removed = 0;
    for (const r of runs.slice(n)) {
      try { deps().fs.unlinkSync(r.file); removed += 1; } catch { /* yoksay */ }
    }
    return removed;
  }

  const api = {
    SCHEMA,
    LEGACY_SCHEMA,
    TRANSIENT_TYPES,
    TRANSIENT_TTL_MS,
    OUTPUT_CLIP,
    MAX_RUN_BYTES,
    isTransient,
    clipOutput,
    sanitizePayload,
    reduce,
    project,
    freshState,
    stable,
    runsDir,
    runFile,
    createLedger,
    parseLines,
    replay,
    replayProject,
    listRuns,
    listWorkspaceRuns,
    findRun,
    rootOf,
    parentOf,
    identityOf,
    eventIdFor,
    stepsOf,
    stateOf,
    describeRun,
    criteriaSummaryOf,
    criteriaScopeOf,
    criteriaEvidenceOf,
    evidenceSummaryOf,
    pruneRuns,
  };

  if (root) root.RemonaRunEvents = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);
