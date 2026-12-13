// reMona — Messages API ↔ Chat Completions adaptörü (sağlayıcı ağ geçidi içinde).
//
// `/v1/messages` sohbet protokolü Chat Completions'dan farklıdır (`system` ayrı alan,
// içerik blokları, SSE olayları content_block_delta…). Renderer ve arayüz ortak bir
// sohbet biçimi konuştuğu için çeviri burada yapılır:
//
//   istek : /v1/chat/completions gövdesi → /v1/messages
//   yanıt : /v1/messages SSE olayları → chat.completion.chunk deltaları
//
// Kapsam: metin + düşünce (thinking_delta → reasoning_content) + görsel girdi.
// Araç çağrısı (tool_use) ÇEVİRİLMEZ: coder koşusu zaten yalnız /v1/agent/run
// sunan köprü sağlayıcısında çalışır; burada `tools` alanı yok sayılır.
'use strict';

const modelRules = require('./model-rules');

const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 8192;
const MAX_MAX_TOKENS = 64000;

// ── istek çevirisi ────────────────────────────────────────────────────────

function contentToAnthropic(content) {
  if (typeof content === 'string') return content;
  const parts = [];
  for (const p of Array.isArray(content) ? content : []) {
    if (!p || typeof p !== 'object') continue;
    if (p.type === 'text') {
      parts.push({ type: 'text', text: String(p.text || '') });
    } else if (p.type === 'image_url') {
      const url = String((p.image_url && p.image_url.url) || '');
      const m = /^data:([^;]+);base64,([\s\S]+)$/.exec(url);
      if (m) parts.push({ type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } });
    }
  }
  if (!parts.length) return '';
  if (parts.length === 1 && parts[0].type === 'text') return parts[0].text;
  return parts;
}

// isThinkingModel — modelin düşünme (thinking) yeteneğine sahip olup olmadığını
// saptar. Adında thinking/reason geçen veya 3.7+ sürüm etiketli modeller destekler.
function isThinkingModel(model) {
  const m = String(model || '').trim().toLowerCase();
  if (!m) return false;
  return m.includes('3-7') || m.includes('3.7') || m.includes('thinking') || m.includes('reason');
}

// effortToBudget — efor seviyesini (metin veya sayı) Messages protokolünün
// beklediği budget_tokens tamsayısına çevirir (en az 1024; 0 = kapalı).
function effortToBudget(effort) {
  const lv = String(effort || '').trim().toLowerCase();
  if (!lv || lv === 'none' || lv === '0') return 0;
  if (lv === 'minimal') return 1024;
  if (lv === 'low') return 2048;
  if (lv === 'medium') return 8192;
  if (lv === 'high') return 16384;
  if (lv === 'xhigh' || lv === 'max') return 32768;
  const n = Math.round(Number(lv));
  if (Number.isFinite(n) && n >= 1024) return Math.min(n, MAX_MAX_TOKENS - 1024);
  return 0;
}

// buildRequest — Chat Completions gövdesini Messages gövdesine çevirir. `model` çağıran
// tarafından (ön ekleri soyulmuş hâlde) verilir.
function buildRequest(body, model) {
  const systemParts = [];
  const messages = [];
  for (const m of Array.isArray(body && body.messages) ? body.messages : []) {
    if (!m || typeof m !== 'object') continue;
    const role = m.role === 'assistant' ? 'assistant' : (m.role === 'system' ? 'system' : 'user');
    const content = contentToAnthropic(m.content);
    if (role === 'system') {
      if (typeof content === 'string' && content.trim()) systemParts.push(content);
      else if (Array.isArray(content)) for (const p of content) if (p.type === 'text' && p.text) systemParts.push(p.text);
      continue;
    }
    messages.push({ role, content });
  }
  // Messages ardışık aynı roldeki iletileri kabul eder ama tek tur gibi
  // davranır; birleştirmek bağlamı korur (boş içerikli turlar düşer).
  const merged = [];
  for (const m of messages) {
    const prev = merged[merged.length - 1];
    const prevEmpty = !prev || (typeof prev.content === 'string' && !prev.content);
    if (prev && prev.role === m.role && !prevEmpty) {
      if (typeof prev.content === 'string' && typeof m.content === 'string') prev.content += '\n\n' + m.content;
      else if (Array.isArray(prev.content) && Array.isArray(m.content)) prev.content = prev.content.concat(m.content);
      else if (typeof prev.content === 'string') prev.content = [{ type: 'text', text: prev.content }].concat(Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content }]);
      else prev.content = prev.content.concat([{ type: 'text', text: String(m.content || '') }]);
    } else if (prev && prev.role === m.role && prevEmpty) {
      merged[merged.length - 1] = m;
    } else {
      merged.push(m);
    }
  }
  if (!merged.length) merged.push({ role: 'user', content: '' });

  const out = {
    model,
    messages: merged,
    max_tokens: Number.isFinite(body && body.max_tokens) && body.max_tokens > 0
      ? Math.min(Math.round(body.max_tokens), MAX_MAX_TOKENS)
      : DEFAULT_MAX_TOKENS,
    stream: !(body && body.stream === false),
  };
  const system = systemParts.join('\n\n').trim();
  if (system) out.system = system;
  if (body && Number.isFinite(body.temperature)) out.temperature = body.temperature;
  if (body && Number.isFinite(body.top_p)) out.top_p = body.top_p;
  if (body && Array.isArray(body.stop) && body.stop.length) out.stop_sequences = body.stop.slice(0, 4);

  // Düşünme eforu (thinking): kullanıcı efor seçtiyse ve model düşünmeyi
  // destekliyorsa (ajan 3.7+ vb.) Messages `thinking` nesnesi kurulur.
  // Kullanıcı model ayarlarında doğrudan {thinking:...} eşlemesi verdiyse o kazanır.
  const effort = (body && (body.reasoning_effort || body.effortLevel)) || '';
  if (body && body.thinking && typeof body.thinking === 'object') {
    out.thinking = body.thinking;
  } else if (effort && isThinkingModel(model)) {
    const budget = effortToBudget(effort);
    if (budget > 0) {
      out.thinking = { type: 'enabled', budget_tokens: budget };
    }
  }

  // Kural motoru (reMona modelApiRules portu): ajan DIŞI modeller — reMona,
  // bigmodel gibi Messages protokolü konuşan GLM hatları — efor seçildiğinde
  // bugüne kadar HİÇBİR şey göndermiyordu (isThinkingModel yalnız ajan
  // ailesini tanır). Kural `map`'i eforu uca çevirir:
  //   disabled → { thinking: { type: 'disabled' } }
  //   diğerleri → { thinking: { type: 'adaptive' }, output_config: { effort } }
  // Yama yalnız `thinking` HENÜZ kurulmadıysa uygulanır: ajan
  // enabled+budget_tokens yolu korunur, kural onu ezmez.
  // `effortForDeclared`: yalnız kuralın SEVİYE İLAN ETTİĞİ modellerde yama
  // üretir. Aksi hâlde düşünmeyi desteklemeyen bir modele (ajan 3.5)
  // thinking gönderilir ve uç 400 döner — ölçüldü (check:effortadvanced).

  if (!out.thinking && effort) {
    const patch = modelRules.effortForDeclared({ apiType: 'anthropic-messages' }, model, String(effort));
    if (patch) {
      for (const [key, value] of Object.entries(patch)) out[key] = value;
    }
  }

  // Messages kuralı: thinking etkinse max_tokens > budget_tokens olmalıdır.
  // Ayrıca temperature (ve top_p) thinking ile kullanılamaz (uç 400 döner).
  if (out.thinking && out.thinking.type === 'enabled') {
    const minTokens = (Number(out.thinking.budget_tokens) || 0) + 2048;
    out.max_tokens = Math.min(Math.max(out.max_tokens, minTokens), MAX_MAX_TOKENS);
    delete out.temperature;
    delete out.top_p;
  }

  return out;
}

function authHeaders(apiKey) {
  return { 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VERSION };
}

// ── yanıt çevirisi ────────────────────────────────────────────────────────

function stopReason(reason) {
  switch (String(reason || '')) {
    case 'max_tokens': return 'length';
    case 'tool_use': return 'tool_calls';
    default: return 'stop';
  }
}

// Yalnız GELEN anahtarları üretir. message_delta yalnız output_tokens
// taşır; 0 doldurmak, message_start'tan gelen gerçek prompt sayısını
// message_delta'nin birleştirmesinde siliyordu (her tur prompt_tokens: 0).
// Cache sayaçları da korunur: Messages input_tokens cache'i DIŞLAR
// (cache_read ayrı sayılır) — istemci önbellek isabet oranını proxy modda
// da hesaplayabilsin diye hem normalize (prompt_tokens_details) hem ham
// (cache_read_input_tokens) alan taşınır.
function usageOf(u) {
  if (!u || typeof u !== 'object') return undefined;
  const out = {};
  if (u.input_tokens != null) out.prompt_tokens = Number(u.input_tokens) || 0;
  if (u.output_tokens != null) out.completion_tokens = Number(u.output_tokens) || 0;
  const cached = Number(u.cache_read_input_tokens) || 0;
  const write = Number(u.cache_creation_input_tokens) || 0;
  if (cached) {
    out.prompt_tokens_details = { cached_tokens: cached };
    out.cache_read_input_tokens = cached;
  }
  if (write) out.cache_creation_input_tokens = write;
  out.total_tokens = (out.prompt_tokens || 0) + (out.completion_tokens || 0);
  return Object.keys(out).length > 1 ? out : undefined;
}

// fromResponse — akışsız Messages yanıtını Chat Completions biçimine çevirir.
function fromResponse(json) {
  const blocks = Array.isArray(json && json.content) ? json.content : [];
  let text = '';
  let reasoning = '';
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue;
    if (b.type === 'text') text += String(b.text || '');
    else if (b.type === 'thinking') reasoning += String(b.thinking || '');
  }
  const message = { role: 'assistant', content: text };
  if (reasoning) message.reasoning_content = reasoning;
  return {
    id: String((json && json.id) || 'chatcmpl-anthropic'),
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: String((json && json.model) || ''),
    choices: [{ index: 0, message, finish_reason: stopReason(json && json.stop_reason) }],
    usage: usageOf(json && json.usage),
  };
}

// sseChunk — Chat Completions akış parçası üretir.
function chunkFrame(model, delta, finish) {
  const payload = {
    id: 'chatcmpl-anthropic',
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finish || null }],
  };
  return 'data: ' + JSON.stringify(payload) + '\n\n';
}

// sourcesOf — sunucu aramasının (web_search) kaynaklarını kaynak-paneli
// biçimine çevirir. İki kaynak: (a) web_search_tool_result içeriği
// ({type:'web_search_result', url, title}), (b) metin atıfları
// ({type:'web_search_result_location', url, title, cited_text}).
function hostOf(url) {
  try { return new URL(String(url || '')).hostname.replace(/^www\./, ''); } catch { return ''; }
}

function sourcesOf(list) {
  const out = [];
  for (const r of Array.isArray(list) ? list : []) {
    const url = String((r && (r.url || r.source)) || '');
    if (!url) continue;
    out.push({
      title: String((r && (r.title || r.document_title)) || url),
      url,
      host: hostOf(url),
      text: String((r && (r.cited_text || r.text)) || '').slice(0, 300),
    });
  }
  return out;
}

// Chat Completions istemcisine SSE akar. `send`/`end` çağıran (ağ geçidi) tarafından
// verilir; adaptör HTTP ayrıntısı bilmez.
function createStreamTranslator({ model, send, end }) {
  let buf = '';
  let curEvent = '';
  let curData = '';
  let finishSent = false;
  let usage = null;
  let stop = 'stop';
  // Araç çağrısı blokları: Messages her bloğa kendi index'ini verir,
  // Chat Completions yemek tarafı ise 'index' alanıyla birleştirir. Bu eşleme blokların
  // görünme SIRASINA göre verilir ki paralel araçlar birbirine karışmasın.
  const blocks = new Map();
  const callIndexByBlock = new Map();
  function callIndexOf(blockIndex) {
    const k = String(blockIndex);
    if (!callIndexByBlock.has(k)) callIndexByBlock.set(k, callIndexByBlock.size);
    return callIndexByBlock.get(k);
  }

  const finish = () => {
    if (!finishSent) {
      finishSent = true;
      // 'tool_calls' YALNIZ gerçekten bir araç çağrısı yayınlandıysa:
      // stop_reason 'tool_use' deyip boş tool_calls dizisi göndermek,
      // Chat Completions istemcisini "bitti" sanıp döngüyü kapatıyordu.
      const emittedToolCall = Array.from(blocks.values()).some((b) => b && b.name);
      send(chunkFrame(model, {}, emittedToolCall ? 'tool_calls' : stopReason(stop)));
      if (usage) {
        send('data: ' + JSON.stringify({
          id: 'chatcmpl-anthropic', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000),
          model, choices: [{ index: 0, delta: {}, finish_reason: null }], usage,
        }) + '\n\n');
      }
      send('data: [DONE]\n\n');
    }
  };

  const handle = (event, data) => {
    if (data === '[DONE]') return;
    let j = null;
    try { j = JSON.parse(data); } catch { return; }
    if (!j || typeof j !== 'object') return;
    if (j.type === 'error') {
      const msg = String((j.error && j.error.message) || j.error || 'anthropic hatası');
      send('data: ' + JSON.stringify({ error: { message: msg, type: 'upstream_error' } }) + '\n\n');
      finishSent = true; // hata sonrası ek kare yok
      end();
      return;
    }
    const type = String(j.type || event || '');
    switch (type) {
      case 'message_start':
        if (j.message && j.message.usage) usage = usageOf(j.message.usage) || usage;
        send(chunkFrame(model, { role: 'assistant' }));
        break;
      // Araç çağrısı bloklarının KENDİSİ bu iki olayla gelir:
      // content_block_start (id + name) ve input_json_delta (kısmi JSON).
      // İkisi de yok sayılıyordu: stop_reason 'tool_use' idi ve
      // finish_reason 'tool_calls' olarak YAYIMLANIYORDU ama tool_calls
      // dizisi BOŞTU — eylem sessizce yok oluyor, tur "bitti" diye kapanıyordu.
      // Zen bu yolu kullandığı için coder araçları hiç çalışmıyordu.
      case 'content_block_start': {
        const b = j.content_block || {};
        if (b.type === 'tool_use') {
          const id = String(b.id || 'call_' + j.index);
          blocks.set(String(j.index), { id, name: String(b.name || ''), json: '' });
          send(chunkFrame(model, {
            tool_calls: [{
              index: callIndexOf(j.index),
              id,
              type: 'function',
              function: { name: String(b.name || ''), arguments: '' },
            }],
          }));
        }
        // Yerleşik (sunucu) web aramasının sonuç bloğu: arama sağlayıcının
        // sunucusunda koştu, sonuç listesi burada gelir. Kaynak paneline
        // `search_sources` çerçevesiyle aktarılır — istemci döngüsü gerekmez.
        else if (b.type === 'web_search_tool_result') {
          const src = sourcesOf(b.content);
          if (src.length) send(chunkFrame(model, { search_sources: src }));
        }
        break;
      }
      case 'content_block_delta': {
        const d = j.delta || {};
        if (d.type === 'text_delta' && d.text) {
          send(chunkFrame(model, { content: String(d.text) }));
          // Metin atıfları: hangi cümle hangi sayfadan geldi.
          const cited = sourcesOf(d.citations);
          if (cited.length) send(chunkFrame(model, { search_sources: cited }));
        }
        else if (d.type === 'thinking_delta' && d.thinking) send(chunkFrame(model, { reasoning_content: String(d.thinking) }));
        else if (d.type === 'input_json_delta') {
          const partial = String((d && d.partial_json) || '');
          const blk = blocks.get(String(j.index));
          if (blk) blk.json += partial;
          if (partial) {
            send(chunkFrame(model, {
              tool_calls: [{ index: callIndexOf(j.index), function: { arguments: partial } }],
            }));
          }
        }
        break;
      }
      case 'message_delta':
        if (j.delta && j.delta.stop_reason) stop = j.delta.stop_reason;
        // message_delta yalnız output_tokens taşır. usageOf çağrısı
        // prompt_tokens'i 0'a düşürüp message_start'tan gelen GERÇEK prompt
        // sayısını siliyordu; birleştirmek gerekiyor.
        if (j.usage) {
          usage = Object.assign({}, usage || {}, usageOf(j.usage));
          // total_tokens daima prompt+completion olmalı: message_delta
          // yalnız output_tokens taşıdığı için birleştirme sonrası toplam
          // yanlış (5) kalıyordu.
          usage.total_tokens = (usage.prompt_tokens || 0) + (usage.completion_tokens || 0);
        }
        break;
      case 'message_stop':
        finish();
        break;
      default:
        break;
    }
  };

  return {
    // feed — yukarıdan gelen ham SSE baytlarını işler (parça sınırları
    // ortadan bölünebilir; satır tamponu burada tutulur).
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
    // close — akış bittiğinde: yarım kalan çerçeve işlenir, [DONE] garanti edilir.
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
  authHeaders,
  ANTHROPIC_VERSION,
  isThinkingModel,
  effortToBudget,
};
