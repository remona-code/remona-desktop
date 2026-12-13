// reMona — metin içi araç çağrısı (XML/JSON) geri düşüşü (ANA SÜREÇ, saf katman).
//
// NEDEN: bazı modeller araç ("function calling") API'sini desteklemez ama
// yine de "şu dosyayı oku" gibi bir niyet üretir. Bugün bu niyet düz metin
// olarak kalıyor: ajan hiçbir şey yapamıyor, kullanıcı elle kopyalıyor.
// Void'in sözleşmesi bunu tersine çevirir — model aracı METİN olarak ister,
// istemci yakalar, çalıştırır ve sonucu yine METİN olarak geri verir.
//
// SÖZLEŞME (void eşi):
//   · YALNIZ `capabilities.tools === false` iken devreye girer. Araç API'si
//     destekleyen modelde metin çağrısı ARANMAZ (iki kanal karışmasın).
//   · Tur başına TEK çağrı: ilk geçerli blok alınır, gerisi yok sayılır.
//   · Sonuç `tool` rolüyle değil, KULLANICI turu içinde `TOOL RESULT` bloğu
//     olarak döner (araçsız modelde tool rolü yoktur).
//   · Bilinmeyen araç ya da bozuk JSON → YAPILANDIRILMIŞ HATA; koşu ölmez.
//
// Kabul edilen üç biçim:
//   1. <tool name="read_file">{"path":"a.js"}</tool>
//   2. ```tool\n{"name":"read_file","path":"a.js"}\n```   (ad gövdede)
//   3. ```json\n{"tool":"read_file","args":{...}}\n```     (JSON-only)
//
// Yan etki YOK: bu katman yalnız ayrıştırır.

'use strict';

const MAX_ARGS_BYTES = 64 * 1024;
const MAX_SCAN = 512 * 1024; // devasa metinde regex taraması kilitlenmesin

// ARAÇ ADI — modelin uydurabileceği serbest metin; yalnız
// [a-z0-9_.:-] kabul edilir (kabuk/URL enjeksiyonu anlamsız kalsın).
const NAME_RE = /^[A-Za-z0-9_.:-]{1,80}$/;

function safeName(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!NAME_RE.test(s)) return '';
  return s;
}

// parseArgs — JSON nesnesi beklenir. Dizi/skalar da kabul edilir ama
// `args` alanına sarılır (model bazen doğrudan değeri yazar).
function parseArgs(text) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw) return { ok: true, args: {} };
  if (raw.length > MAX_ARGS_BYTES) return { ok: false, error: 'argüman gövdesi çok büyük (64 KiB üstü)' };
  let j;
  try { j = JSON.parse(raw); } catch (e) {
    // ```json bloğunda gövde biçimli olabilir: süslü parantez dışını at.
    const a = raw.indexOf('{');
    const b = raw.lastIndexOf('}');
    if (a >= 0 && b > a) {
      try { j = JSON.parse(raw.slice(a, b + 1)); } catch { /* düşer */ }
    }
    if (j === undefined) return { ok: false, error: `argümanlar JSON değil: ${String((e && e.message) || e).slice(0, 120)}` };
  }
  if (j && typeof j === 'object' && !Array.isArray(j)) return { ok: true, args: j };
  return { ok: true, args: { value: j } };
}

// ── biçim 1: <tool name="…">…</tool> ────────────────────────────────────────

const TAG_RE = /<tool\b([^>]*)>([\s\S]*?)<\/tool\s*>/i;

function fromTag(text) {
  const m = TAG_RE.exec(text);
  if (!m) return null;
  const attrs = String(m[1] || '');
  const body = String(m[2] || '');
  const nm = /\bname\s*=\s*["']([^"']+)["']/i.exec(attrs);
  const name = safeName(nm ? nm[1] : '');
  if (!name) {
    return { ok: false, error: '<tool> bloğunda geçerli `name` özniteliği yok', format: 'tag' };
  }
  const parsed = parseArgs(body);
  if (!parsed.ok) return { ok: false, error: parsed.error, format: 'tag', name };
  return { ok: true, name, args: parsed.args, format: 'tag', matched: m[0] };
}

// ── biçim 2/3: ```tool … ``` ve ```json … ``` ───────────────────────────────

const FENCE_RE = /```(tool|json)\s*\n([\s\S]*?)```/gi;

function fromFence(text) {
  FENCE_RE.lastIndex = 0;
  let m;
  while ((m = FENCE_RE.exec(text)) !== null) {
    const lang = String(m[1] || '').toLowerCase();
    const body = String(m[2] || '').trim();
    if (!body) continue;
    let j;
    try { j = JSON.parse(body); } catch { continue; }
    if (!j || typeof j !== 'object' || Array.isArray(j)) continue;

    // Ad: `name` | `tool` | `tool_name` alanlarından biri.
    const rawName = j.name || j.tool || j.tool_name;
    const name = safeName(rawName);
    if (!name) {
      // ```tool bloğunda ad gövdede YOKSA bu bir araç çağrısı değildir
      // (model örnek kod bloğu yazmış olabilir) — sessizce atla.
      if (lang === 'json') {
        return { ok: false, error: 'JSON bloğunda `name`/`tool` alanı yok', format: 'json' };
      }
      continue;
    }
    // Argümanlar: `args`/`arguments`/`parameters` nesnesi ya da kalan alanlar.
    let args = j.args || j.arguments || j.parameters;
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      const rest = { ...j };
      delete rest.name; delete rest.tool; delete rest.tool_name;
      delete rest.args; delete rest.arguments; delete rest.parameters;
      args = Object.keys(rest).length ? rest : {};
    }
    return { ok: true, name, args, format: lang === 'json' ? 'json' : 'fence', matched: m[0] };
  }
  return null;
}

// ── dışa açık ───────────────────────────────────────────────────────────────

// extractToolCall — metinden TEK araç çağrısı çıkarır.
//
// Döner:
//   { found: false }                                   → çağrı yok
//   { found: true, ok: true, name, args, format, matched }
//   { found: true, ok: false, error, format?, name? }   → çağrı VAR ama bozuk
//
// "found:false" ile "ok:false" ayrımı önemli: bozuk çağrı modele geri
// bildirilir (düzeltsin), hiç çağrı olmaması ise normal düz metin yanıtıdır.
function extractToolCall(text) {
  const src = String(text == null ? '' : text);
  if (!src.trim()) return { found: false };
  if (src.length > MAX_SCAN) return { found: false };

  const tag = fromTag(src);
  if (tag) return { found: true, ...tag };

  const fence = fromFence(src);
  if (fence) return { found: true, ...fence };

  return { found: false };
}

// ── araçsız model için istem sözleşmesi ─────────────────────────────────────

// xmlContract — sistem istemine eklenecek bölüm. Araç API'si olmayan modele
// "nasıl araç isteyeceğini" SÖYLEMEZSE geri düşüş hiç tetiklenmez.
function xmlContract(toolNames) {
  const list = Array.isArray(toolNames) ? toolNames.filter(Boolean) : [];
  const lines = [
    '## Araç çağırma (metin biçimi)',
    '',
    'Bu modelde araç API\'si YOK. Bir araca ihtiyacın olduğunda, isteği TAM OLARAK',
    'aşağıdaki biçimde ve yanıtın SONUNDA yaz; istemci onu çalıştırır ve sonucu',
    '`TOOL RESULT` bloğu olarak sana geri verir:',
    '',
    '<tool name="ARAÇ_ADI">{"argüman":"değer"}</tool>',
    '',
    '- Tur başına EN FAZLA BİR araç çağrısı yaz.',
    '- Argümanlar geçerli JSON olmalı (tek satır ya da girintili, fark etmez).',
    '- Araç çağrısı yazdıysan başka bir şey yazma; sonucu bekleyeceksin.',
    '- Araç gerekmiyorsa düz metin yanıt ver — blok yazma.',
  ];
  if (list.length) {
    lines.push('', 'Kullanılabilir araçlar: ' + list.join(', '));
  }
  return lines.join('\n');
}

// formatToolResult — sonucu modele dönecek METİN bloğuna çevirir.
// Sonuç uzunsa kesilir: araçsız modelin bağlamı zaten dar.
function formatToolResult(name, result, opts = {}) {
  const maxChars = Number(opts.maxChars) > 0 ? Number(opts.maxChars) : 8000;
  const err = !!(result && result.isError);
  const body = result == null ? ''
    : (typeof result === 'string' ? result : String(result.output != null ? result.output : JSON.stringify(result)));
  const clipped = body.length > maxChars
    ? body.slice(0, maxChars) + `\n… (kısaltıldı: ${body.length - maxChars} karakter daha var)`
    : body;
  const head = `TOOL RESULT (${String(name || 'araç')}${err ? ' · HATA' : ''})`;
  return [head, '```text', clipped, '```'].join('\n');
}

// formatToolError — çağrı çalıştırılamadığında modele dönen yapılandırılmış hata.
// Koşu ÖLMEZ: model biçimi düzeltip yeniden dener.
function formatToolError(name, reason) {
  return [
    `TOOL ERROR${name ? ' (' + name + ')' : ''}`,
    '```text',
    String(reason || 'araç çağrısı çözülemedi'),
    '```',
    'Biçimi düzeltip TEK bir <tool name="…">{json}</tool> bloğu ile yeniden dene.',
  ].join('\n');
}

// stripToolSyntax — gösterim için çağrı bloğunu metinden çıkarır (kullanıcı
// arayüzde ham XML görmesin). Çağrı yoksa metin AYNEN döner.
function stripToolSyntax(text) {
  const src = String(text == null ? '' : text);
  let out = src;
  const tag = TAG_RE.exec(out);
  if (tag) out = out.replace(tag[0], '');
  FENCE_RE.lastIndex = 0;
  let m;
  while ((m = FENCE_RE.exec(out)) !== null) {
    const body = String(m[2] || '').trim();
    let isCall = false;
    try {
      const j = JSON.parse(body);
      isCall = !!(j && typeof j === 'object' && (j.name || j.tool || j.tool_name));
    } catch { isCall = false; }
    if (isCall) { out = out.replace(m[0], ''); break; }
  }
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

// shouldUse — geri düşüş devrede mi? YALNIZ açık `tools:false` bildiriminde.
function shouldUse(caps) {
  return !!(caps && caps.tools === false);
}

module.exports = {
  extractToolCall,
  xmlContract,
  formatToolResult,
  formatToolError,
  stripToolSyntax,
  shouldUse,
  safeName,
  parseArgs,
};
