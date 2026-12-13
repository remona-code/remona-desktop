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
//      yazılmaz. Defter satırı: { v, runId, chatId, seq, at, turn, type, payload }.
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
(function (root) {
  'use strict';

  const SCHEMA = 1;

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
        state.meta.cost = j;
        return true;
      }
      case 'compaction': {
        state.meta.compaction = j;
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
  function project(events, opts) {
    const st = freshState();
    const list = Array.isArray(events) ? events : [];
    for (const ev of list) {
      if (!ev) continue;
      const type = ev.type || (ev.record && ev.record.type);
      if (!type) continue;
      const payload = ev.payload !== undefined ? ev.payload : (ev.record && ev.record.payload);
      reduce(st, { type, payload }, opts);
    }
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
      nodeDeps = { fs: require('node:fs'), path: require('node:path') };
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
    const stats = { written: 0, skippedTransient: 0, errors: 0, bytes: 0, overflow: false, skippedCorrupt: 0 };
    const live = []; // geçici kuyruk: { at, record }
    let seq = 0;
    let opened = false;
    let dead = !file || !d;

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
          record = { v: SCHEMA, runId, chatId, seq, at: t, turn, type: String(type), payload: sanitizePayload(payload) };
          live.push({ at: t, record });
          if (live.length > LIVE_TAIL_MAX) live.shift();
          dropExpired(t);
          stats.skippedTransient += 1;
          return record;
        }
        seq += 1;
        record = { v: SCHEMA, runId, chatId, seq, at: t, turn, type: String(type), payload: sanitizePayload(payload) };
        if (!ensureDir()) return record;
        let line = JSON.stringify(record) + '\n';
        let buf = Buffer.from(line, 'utf8');
        if (buf.length > LINE_MAX_BYTES) {
          // Tek olay satır tavanını aşarsa gövde yerine işaret yazılır.
          record = { v: SCHEMA, runId, chatId, seq, at: t, turn, type: String(type), payload: { truncated: true, note: 'olay gövdesi satır tavanını aştı' } };
          line = JSON.stringify(record) + '\n';
          buf = Buffer.from(line, 'utf8');
        }
        if (stats.bytes + buf.length > MAX_RUN_BYTES) {
          if (!stats.overflow) {
            stats.overflow = true;
            const mark = JSON.stringify({ v: SCHEMA, runId, chatId, seq: seq + 1, at: t, turn, type: 'ledger_overflow', payload: { maxBytes: MAX_RUN_BYTES } }) + '\n';
            try { d.fs.appendFileSync(file, mark); } catch { stats.errors++; }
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

    return { emit, liveTail, file, stats, runId, chatId, nextSeq: () => seq + 1 };
  }

  // parseLines — JSONL ayrıştırıcısı: bozuk satır SAYILIR, koşu ölmez.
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
      events.push(obj);
    }
    // Sıra numarası bozulmuşsa (elle düzenleme, iki yazıcı) sırala: projeksiyon
    // olay SIRASINA bağlıdır, dosya sırasına değil.
    events.sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0));
    return { events, skippedLines: skipped };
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

  // replayProject — defterden doğrudan zaman çizelgesi.
  function replayProject(opts) {
    const r = replay(opts);
    const proj = project(r.events);
    return { parts: proj.parts, meta: proj.meta, skippedLines: r.skippedLines, events: r.events.length, file: r.file, missing: r.missing === true };
  }

  function listRuns(workspaceRoot, chatId) {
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

  // pruneRuns — sohbet başına en yeni `keep` koşu kalır (disk tavanı).
  function pruneRuns(workspaceRoot, chatId, keep) {
    const n = Math.max(1, Number(keep) || 40);
    const runs = listRuns(workspaceRoot, chatId);
    let removed = 0;
    for (const r of runs.slice(n)) {
      try { deps().fs.unlinkSync(r.file); removed += 1; } catch { /* yoksay */ }
    }
    return removed;
  }

  const api = {
    SCHEMA,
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
    pruneRuns,
  };

  if (root) root.RemonaRunEvents = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);
