// reMona — görsel üretim modülü (ANA SÜREÇ).
//
// Hem yerleşik `generate_image` aracını (özel `/v1/images/generations` HTTP ucu
// veya MCP görsel sunucusu) hem de Ayarlar → Görsel üretimi sekmesindeki
// bağlantı testini yürütür. API anahtarı yalnız providers.json'da tutulur
// (providers/store.js → getImageGen) ve buraya doğrudan ana süreçten gelir.
'use strict';

const fs = require('fs');
const path = require('path');

const IMAGE_PRESETS = {
  custom: {
    id: 'custom',
    label: 'Özel Uç Nokta (/v1/images/generations)',
    baseUrl: '',
    defaultModel: '',
    keyHint: 'sk-…',
    keyOptional: false,
  },
  mcp: {
    id: 'mcp',
    label: 'MCP Görsel Sunucusu',
    baseUrl: '',
    defaultModel: '',
    keyHint: '',
    keyOptional: true,
  },
};

function parseSizeDimensions(sizeStr) {
  const m = /^(\d{2,4})x(\d{2,4})$/i.exec(String(sizeStr || '').trim());
  if (!m) return { width: 1024, height: 1024, size: '1024x1024' };
  const width = Math.max(256, Math.min(2048, Number(m[1]) || 1024));
  const height = Math.max(256, Math.min(2048, Number(m[2]) || 1024));
  return { width, height, size: `${width}x${height}` };
}

function detectMimeFromBuffer(buf, fallback = 'image/png') {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return fallback;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
      buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'image/webp';
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
  return fallback;
}

function extForMime(mime) {
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/gif') return 'gif';
  return 'png';
}

function parseDataUrl(dataUrl) {
  const m = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(dataUrl || '').trim());
  if (!m) return null;
  const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  const mime = detectMimeFromBuffer(buf, m[1].toLowerCase());
  return { buf, mime, dataUrl: `data:${mime};base64,${buf.toString('base64')}` };
}

async function fetchUrlAsImage(url, fetchFn, signal) {
  const res = await fetchFn(url, { signal });
  if (!res.ok) {
    throw new Error(`Görsel indirilemedi (HTTP ${res.status})`);
  }
  const ab = await res.arrayBuffer();
  const buf = Buffer.from(ab);
  if (!buf.length) throw new Error('Görsel yanıtı boş döndü');
  const ct = String((res.headers && res.headers.get && res.headers.get('content-type')) || '').split(';')[0].trim().toLowerCase();
  const mime = detectMimeFromBuffer(buf, ct.startsWith('image/') ? ct : 'image/png');
  return {
    buf,
    mime,
    dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
  };
}

function resolveSafeTarget(workspace, rawPath, ext) {
  if (!workspace || typeof workspace !== 'string') return null;
  const wsRoot = path.resolve(workspace);
  let rel = String(rawPath || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!rel) {
    rel = `.remona/images/img-${Date.now()}.${ext || 'png'}`;
  } else if (!/\.(png|jpe?g|webp|gif)$/i.test(rel)) {
    rel = `${rel}.${ext || 'png'}`;
  }
  const abs = path.resolve(wsRoot, rel);
  const relCheck = path.relative(wsRoot, abs);
  if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
    throw new Error(`Hedef yol çalışma alanı dışında: ${rawPath}`);
  }
  return { abs, rel: relCheck.replace(/\\/g, '/') };
}

async function callOpenAiCompatible({ baseUrl, apiKey, model, prompt, size, fetchFn, signal }) {
  const cleanBase = String(baseUrl || '').replace(/\/+$/, '');
  if (!cleanBase) throw new Error('Görsel üretimi için uç nokta adresi (baseUrl) gerekli');
  const endpoint = /\/images\/generations$/i.test(cleanBase)
    ? cleanBase
    : `${cleanBase}/images/generations`;

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const body = {
    prompt,
    n: 1,
    size: size || '1024x1024',
  };
  if (model) body.model = model;

  const res = await fetchFn(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });

  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }

  if (!res.ok) {
    const errMsg = (json && json.error && (json.error.message || json.error)) || (json && json.message) || text.slice(0, 300) || `HTTP ${res.status}`;
    throw new Error(`Görsel API hatası (${res.status}): ${errMsg}`);
  }

  const item = json && Array.isArray(json.data) ? json.data[0] : (json && json.images && json.images[0]) || null;
  if (!item) throw new Error('Görsel API yanıtında `data[0]` bulunamadı');

  const b64 = item.b64_json || item.base64 || (typeof item === 'string' && !/^https?:\/\//i.test(item) ? item : '');
  if (b64) {
    const parsed = parseDataUrl(b64);
    if (parsed) return parsed;
    const buf = Buffer.from(String(b64).replace(/\s+/g, ''), 'base64');
    const mime = detectMimeFromBuffer(buf, 'image/png');
    return { buf, mime, dataUrl: `data:${mime};base64,${buf.toString('base64')}` };
  }

  const url = item.url || (typeof item === 'string' && /^https?:\/\//i.test(item) ? item : '');
  if (url) {
    const parsed = parseDataUrl(url);
    if (parsed) return parsed;
    return fetchUrlAsImage(url, fetchFn, signal);
  }

  throw new Error('Görsel API yanıtında ne `b64_json` ne de `url` bulundu');
}

async function generateImage(args = {}, cfg = {}, workspace = '', opts = {}) {
  const prompt = String((args && args.prompt) || '').trim();
  if (!prompt) {
    return {
      isError: true,
      output: 'generate_image requires a non-empty `prompt` parameter.',
      display: 'Görsel istemi (prompt) boş',
    };
  }

  const providerId = String((cfg && cfg.provider) || 'custom').trim();
  const preset = IMAGE_PRESETS[providerId] || IMAGE_PRESETS.custom;

  if (providerId === 'mcp') {
    return {
      isError: true,
      output: 'Image generation is configured in MCP mode. Please invoke the connected `mcp__<server>__<tool>` image generation tool from your available MCP tools instead of `generate_image`, or switch the provider in Settings → Görsel üretimi.',
      display: 'MCP görsel sunucusu modunda ilgili `mcp__*` aracını kullanın',
    };
  }

  const apiKey = String((cfg && cfg.apiKey) || '').trim();
  const baseUrl = String((cfg && cfg.baseUrl) || preset.baseUrl || '').trim();
  const model = String((args && args.model) || (cfg && cfg.model) || preset.defaultModel || '').trim();
  const size = String((args && args.size) || (cfg && cfg.size) || '1024x1024').trim();
  const fetchFn = (opts && typeof opts.fetchImpl === 'function') ? opts.fetchImpl : global.fetch;

  if (typeof fetchFn !== 'function') {
    return {
      isError: true,
      output: 'Global fetch is unavailable in this runtime.',
      display: 'Ağ istemcisi (fetch) kullanılamıyor',
    };
  }

  try {
    const hasWs = !!(workspace && typeof workspace === 'string' && workspace.trim());
    const reqPath = args.path || args.file || args.file_path || args.save_path || '';
    if (hasWs && reqPath) {
      // Ağ isteği yapmadan önce hedef yolun çalışma alanı içinde olduğunu doğrula.
      resolveSafeTarget(workspace, reqPath, 'png');
    }

    const result = await callOpenAiCompatible({ baseUrl, apiKey, model, prompt, size, fetchFn, signal: opts.signal });

    const ext = extForMime(result.mime);
    let savedRel = '';
    let savedAbs = '';

    if (hasWs) {
      const target = resolveSafeTarget(workspace, reqPath, ext);
      if (target) {
        fs.mkdirSync(path.dirname(target.abs), { recursive: true });
        fs.writeFileSync(target.abs, result.buf);
        savedRel = target.rel;
        savedAbs = target.abs;
      }
    }

    const kb = Math.max(1, Math.round(result.buf.length / 1024));
    const modelInfo = model ? `${providerId}/${model}` : providerId;
    const summaryLines = [
      `Image generated successfully (${modelInfo}, ${size}, ${kb} KB).`,
      savedRel ? `Saved to workspace file: ${savedRel}` : 'Returned inline as image preview.',
      `Prompt: ${prompt}`,
    ];

    return {
      isError: false,
      output: summaryLines.join('\n'),
      display: savedRel ? `${savedRel} (${kb} KB)` : `Görsel üretildi (${kb} KB)`,
      images: [result.dataUrl],
      dataUrl: result.dataUrl,
      mime: result.mime,
      provider: providerId,
      model,
      size,
      sizeBytes: result.buf.length,
      savedPath: savedRel || '',
      ...(savedRel ? { artifact: savedRel, path: savedAbs } : {}),
    };
  } catch (err) {
    const msg = String((err && err.message) || err);
    return {
      isError: true,
      output: `Image generation failed: ${msg}`,
      display: `Hata: ${msg}`,
    };
  }
}

module.exports = {
  IMAGE_PRESETS,
  generateImage,
  parseSizeDimensions,
  resolveSafeTarget,
};
