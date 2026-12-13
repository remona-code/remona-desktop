// reMona — Chat Completions **Responses API** ↔ Chat Completions chat adaptörü.
//
// Neden: ajan döngüsü Zen bazı modelleri yalnız /v1/responses üzerinden sunar
// (katalog: @ai-sdk/Chat Completions ile işaretli modeller, ör. muse-spark-*). Yanlış uca
// giden istek 500 alır (canlı ölçüldü). Renderer ve coder döngüsü tek bir chat
// biçimi konuştuğu için çeviri burada yapılır:
//
//   istek : chat gövdesi       → /v1/responses gövdesi (input öğeleri, tools)
//   yanıt : Responses SSE olayları → chat.completion.chunk deltaları
//
// Kapsam: metin + düşünce özeti (reasoning summary) + araç çağrıları
// (function_call → tool_calls). Görsel ekleme zen hattında kapalı (zen.js).
//
// Not: responses ucunda `reasoning_effort` GÖNDERİLMEZ — uç bu alanı
// tanımıyor ve 400 döndürüyor (canlı ölçüldü); `stream_options` de yoktur.
'use strict';

const MAX_OUTPUT_TOKENS = 64000;

// ── istek çevirisi ────────────────────────────────────────────────────────

function textOf(content) {
  if (typeof content === 'string') return content;
  const parts = [];
  for (const p of Array.isArray(content) ? content : []) {
    if (!p || typeof p !== 'object') continue;
    if (p.type === 'text' && p.text) parts.push(String(p.text));
    else if (p.type === 'input_text' && p.text) parts.push(String(p.text));
    else if (p.type === 'output_text' && p.text) parts.push(String(p.text));
  }
  return parts.join('\n');
}

function userItem(text) {
  return { type: 'message', role: 'user', content: [{ type: 'input_text', text }] };
}

function assistantItem(text) {
  return { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] };
}

// toolCalls — yerel döngünün araç çağrısı kaydı → Responses function_call
// öğeleri ({type:'function_call', call_id, name, arguments}).
function functionCallItems(list) {
  const out = [];
  for (const tc of Array.isArray(list) ? list : []) {
    if (!tc) continue;
    const fn = tc.function && typeof tc.function === 'object' ? tc.function : null;
    const name = String((fn && fn.name) || tc.name || '').trim();
    if (!name) continue;
    const args = fn && fn.arguments !== undefined ? fn.arguments : tc.arguments;
    out.push({
      type: 'function_call',
      call_id: String(tc.id || `call_${out.length}`),
      name,
      arguments: typeof args === 'string' ? args : JSON.stringify(args === undefined ? {} : args),
    });
  }
  return out;
}

// buildRequest — chat gövdesini Responses gövdesine çevirir. `model` çağıran
// tarafından (ön ekleri soyulmuş hâlde) verilir.
function buildRequest(body, model) {
  const instructions = [];
  const input = [];
  for (const m of Array.isArray(body && body.messages) ? body.messages : []) {
    if (!m || typeof m !== 'object') continue;
    const role = String(m.role || '');
    if (role === 'system' || role === 'developer') {
      const text = textOf(m.content);
      if (text.trim()) instructions.push(text);
      continue;
    }
    if (role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: String(m.tool_call_id || ''),
        output: String(m.content == null ? '' : m.content),
      });
      continue;
    }
    if (role === 'assistant') {
      // Araç çağrıları önce, sonra metin (Responses sırayı böyle bekler).
      input.push(...functionCallItems(m.tool_calls));
      const text = textOf(m.content);
      if (text.trim()) input.push(assistantItem(text));
      continue;
    }
    const text = textOf(m.content);
    if (text !== '') input.push(userItem(text));
  }
  if (!input.length) input.push(userItem(''));

  const out = {
    model,
    input,
    stream: !(body && body.stream === false),
  };
  const system = instructions.join('\n\n').trim();
  if (system) out.instructions = system;

  const tools = [];
  for (const t of Array.isArray(body && body.tools) ? body.tools : []) {
    if (!t) continue;
    const fn = t.function && typeof t.function === 'object' ? t.function : t;
    const name = String(fn.name || '').trim();
    if (!name) continue;
    tools.push({
      type: 'function',
      name,
      ...(fn.description ? { description: String(fn.description) } : {}),
      ...(fn.parameters ? { parameters: fn.parameters } : {}),
    });
  }
  if (tools.length) {
    out.tools = tools;
    if (body && body.tool_choice === 'auto') out.tool_choice = 'auto';
  }

  const maxOut = Number(body && (body.max_tokens !== undefined ? body.max_tokens : body.max_completion_tokens));
  if (Number.isFinite(maxOut) && maxOut > 0) out.max_output_tokens = Math.min(Math.round(maxOut), MAX_OUTPUT_TOKENS);
  if (body && Number.isFinite(body.temperature)) out.temperature = body.temperature;
  if (body && Number.isFinite(body.top_p)) out.top_p = body.top_p;
  return out;
}

function authHeaders(apiKey) {
  return { Authorization: 'Bearer ' + apiKey };
}

// ── yanıt çevirisi ────────────────────────────────────────────────────────

function usageOf(u) {
  if (!u || typeof u !== 'object') return undefined;
  const inTok = Number(u.input_tokens) || 0;
  const outTok = Number(u.output_tokens) || 0;
  if (!inTok && !outTok) return undefined;
  const out = { prompt_tokens: inTok, completion_tokens: outTok, total_tokens: inTok + outTok };
  // Cache sayaçları KORUNUR: istemci (istatistik/ctx paneli) önbellek isabet
  // oranını proxy modda da görebilsin. Responses API detay nesnesi taşır;
  // Messages tarzı ham alanlar geldiyse onlar da okunur.
  const details = u.input_tokens_details && typeof u.input_tokens_details === 'object' ? u.input_tokens_details : {};
  const cached = Number(details.cached_tokens) || Number(u.cache_read_input_tokens) || 0;
  if (cached) out.prompt_tokens_details = { cached_tokens: cached };
  const write = Number(u.cache_creation_input_tokens) || 0;
  if (write) out.cache_write_tokens = write;
  return out;
}

// decodeEvent — tek bir Responses SSE olayını normalize eder (iki tüketici de
// bunu kullanır: ağ geçidi çevirisi ve coder döngüsü).
//   { text } | { reasoning } | { toolCallOpen } | { toolArgs } | { sources }
//   | { done } | { error }
function hostOf(url) {
  try { return new URL(String(url || '')).hostname.replace(/^www\./, ''); } catch { return ''; }
}

function decodeEvent(j) {
  if (!j || typeof j !== 'object') return null;
  const type = String(j.type || '');
  switch (type) {
    case 'response.output_text.delta':
      return j.delta ? { text: String(j.delta) } : null;
    case 'response.reasoning_summary_text.delta':
    case 'response.reasoning_text.delta':
      return j.delta ? { reasoning: String(j.delta) } : null;
    case 'response.output_item.added': {
      const item = j.item || {};
      if (item.type !== 'function_call') return null;
      return { toolCallOpen: {
        itemId: String(item.id || item.call_id || ''),
        callId: String(item.call_id || item.id || ''),
        name: String(item.name || ''),
      } };
    }
    case 'response.function_call_arguments.delta':
      return { toolArgs: { itemId: String(j.item_id || ''), delta: String(j.delta || '') } };
    // Yerleşik arama atıfları: URL atıfları ayrı olayla gelir (Responses
    // API'nin `web_search` aracı). Kaynak paneline aktarılır.
    case 'response.output_text.annotation.added': {
      const a = j.annotation || {};
      if (a.type !== 'url_citation') return null;
      const c = a.url_citation || a;
      const url = String(c.url || '');
      if (!url) return null;
      return { sources: [{ title: String(c.title || url), url, host: hostOf(url), text: String(c.cited_text || '') }] };
    }
    case 'response.completed':
    case 'response.incomplete':
      return { done: true, response: j.response || null };
    case 'response.failed':
    case 'error':
      return { error: String((j.error && j.error.message) || (j.response && j.response.error && j.response.error.message) || 'responses akış hatası') };
    default:
      return null;
  }
}

// finishReasonOf — tamamlanan yanıt araç çağrısı içeriyorsa 'tool_calls'.
function finishReasonOf(response) {
  const output = Array.isArray(response && response.output) ? response.output : [];
  const hasCall = output.some((item) => item && item.type === 'function_call');
  return hasCall ? 'tool_calls' : 'stop';
}

function textOfResponse(response) {
  const output = Array.isArray(response && response.output) ? response.output : [];
  let text = '';
  for (const item of output) {
    if (!item || item.type !== 'message') continue;
    for (const part of Array.isArray(item.content) ? item.content : []) {
      if (part && part.type === 'output_text' && part.text) text += String(part.text);
    }
  }
  return text;
}

// fromResponse — akışsız Responses yanıtını chat tamamlama biçimine çevirir.
function fromResponse(json) {
  const message = { role: 'assistant', content: textOfResponse(json) };
  const toolCalls = [];
  for (const item of Array.isArray(json && json.output) ? json.output : []) {
    if (!item || item.type !== 'function_call') continue;
    toolCalls.push({
      id: String(item.call_id || item.id || `call_${toolCalls.length}`),
      type: 'function',
      function: { name: String(item.name || ''), arguments: String(item.arguments || '{}') },
    });
  }
  if (toolCalls.length) message.tool_calls = toolCalls;
  return {
    id: String((json && json.id) || 'chatcmpl-responses'),
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: String((json && json.model) || ''),
    choices: [{
      index: 0,
      message,
      finish_reason: finishReasonOf(json),
    }],
    usage: usageOf(json && json.usage),
  };
}

function chunkFrame(model, delta, finish) {
  const payload = {
    id: 'chatcmpl-responses',
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finish || null }],
  };
  return 'data: ' + JSON.stringify(payload) + '\n\n';
}

// createStreamTranslator — Responses SSE akışını Chat Completions chat akışına çevirir.
// `send`/`end` çağıran (ağ geçidi) tarafından verilir.
function createStreamTranslator({ model, send, end }) {
  let buf = '';
  let curEvent = '';
  let curData = '';
  let finishSent = false;
  let stop = 'stop';
  let usage = null;
  const calls = new Map(); // itemId → index
  let nextIndex = 0;
  let wroteRole = false;

  const finish = () => {
    if (finishSent) return;
    finishSent = true;
    send(chunkFrame(model, {}, stop));
    if (usage) {
      send('data: ' + JSON.stringify({
        id: 'chatcmpl-responses', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000),
        model, choices: [{ index: 0, delta: {}, finish_reason: null }], usage,
      }) + '\n\n');
    }
    send('data: [DONE]\n\n');
  };

  const handle = (event, data) => {
    if (data === '[DONE]') return;
    let j = null;
    try { j = JSON.parse(data); } catch { return; }
    void event;
    const ev = decodeEvent(j);
    if (!ev) return;
    if (ev.error) {
      send('data: ' + JSON.stringify({ error: { message: ev.error, type: 'upstream_error' } }) + '\n\n');
      finishSent = true; // hata sonrası ek kare yok
      end();
      return;
    }
    if (ev.text) {
      if (!wroteRole) { wroteRole = true; send(chunkFrame(model, { role: 'assistant' })); }
      send(chunkFrame(model, { content: ev.text }));
      return;
    }
    if (ev.reasoning) {
      send(chunkFrame(model, { reasoning_content: ev.reasoning }));
      return;
    }
    // Yerleşik arama kaynakları ayrı delta alanıyla akar (kaynak paneli ve
    // atıf çipleri bu kanalı okur).
    if (ev.sources) {
      send(chunkFrame(model, { search_sources: ev.sources }));
      return;
    }
    if (ev.toolCallOpen) {
      const index = nextIndex++;
      calls.set(ev.toolCallOpen.itemId, index);
      send(chunkFrame(model, { tool_calls: [{
        index,
        id: ev.toolCallOpen.callId,
        type: 'function',
        function: { name: ev.toolCallOpen.name, arguments: '' },
      }] }));
      return;
    }
    if (ev.toolArgs) {
      const index = calls.has(ev.toolArgs.itemId) ? calls.get(ev.toolArgs.itemId) : 0;
      send(chunkFrame(model, { tool_calls: [{ index, function: { arguments: ev.toolArgs.delta } }] }));
      return;
    }
    if (ev.done) {
      usage = usageOf(ev.response && ev.response.usage) || usage;
      stop = finishReasonOf(ev.response);
      finish();
      return;
    }
  };

  return {
    // feed — yukarıdan gelen ham SSE baytları (parça sınırları ortadan
    // bölünebilir; satır tamponu burada tutulur).
    feed(text) {
      buf += text;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        let line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (line === '') {
          if (curData) handle(curEvent, curData.trim());
          curEvent = '';
          curData = '';
          continue;
        }
        if (line.startsWith('event:')) curEvent = line.slice(6).trim();
        else if (line.startsWith('data:')) curData += (curData ? '\n' : '') + line.slice(5).trimStart();
      }
    },
    close() {
      if (curData) handle(curEvent, curData.trim());
      curEvent = '';
      curData = '';
      finish();
      end();
    },
  };
}

module.exports = {
  buildRequest,
  fromResponse,
  createStreamTranslator,
  decodeEvent,
  finishReasonOf,
  authHeaders,
};
