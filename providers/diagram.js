// reMona — `diagram` aracı: mermaid akış şemasını GERÇEK bir .svg dosyasına çevirir.
//
// Neden ayrı modül: çizim mantığı (renderer/flowchart.js) sohbette de aynen
// kullanılır; burada yalnız ARACIN sözleşmesi kurulur — kaynağı doğrula, SVG'yi
// üret, çalışma alanına yaz. Böylece providers/agent.js'te tek satırlık bir
// yürütme dalı kalır ve çizim motoru ayrı ayrı sınanabilir (check:flowchart).
//
// Neden model SVG'yi elle yazmıyor: yerleşim (dereceler, grup kutuları, kenar
// güzergâhları, etiket ölçüsü) hesaplanır — modelin elle çizdiği SVG'de
// kutular üst üste biner ve metin taşar. Model yalnız ŞEMAYI anlatır.
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const flowchart = require('../renderer/flowchart.js');

const DIR_DEFAULT = ['.remona', 'diagrams'];
const MAX_SVG_BYTES = 4 * 1024 * 1024;
const DEFAULT_NAME = 'diyagram.svg';

// build — kaynağı doğrular ve bağımsız (taşınabilir) SVG belgesini üretir.
// Başarısızlık `ok:false` + modele yol gösteren bir cümledir.
function build(code, opts = {}) {
  const src = String(code == null ? '' : code);
  if (!src.trim()) return { ok: false, error: 'code boş — mermaid kaynağını yazın.' };
  if (!flowchart.isFlowchart(src)) {
    return {
      ok: false,
      error: 'kaynak bir mermaid akış şeması değil: ilk satır `flowchart TD` ya da `graph LR` olmalı '
        + '(sequenceDiagram/classDiagram desteklenmiyor).',
    };
  }
  const title = flowchart.titleOf(src) || String(opts.title || '');
  const doc = flowchart.parse(src);
  if (!doc || doc.nodes.size < 2) {
    return {
      ok: false,
      error: 'şema çizilemedi: en az iki düğüm ve geçerli kenar gerekir — düğüm kimliklerini ve okları kontrol edin.',
    };
  }
  const svg = flowchart.document(src, { title });
  if (!svg) {
    return {
      ok: false,
      error: 'şema çizilemedi: yerleşim başarısız oldu — şemayı daha küçük parçalara bölün.',
    };
  }
  if (Buffer.byteLength(svg, 'utf8') > MAX_SVG_BYTES) {
    return { ok: false, error: 'SVG çok büyük; şemayı daha küçük parçalara bölün.' };
  }
  return {
    ok: true,
    svg,
    title,
    name: flowchart.slug(title, 'diyagram') + '.svg',
    nodes: doc ? doc.nodes.size : 0,
    edges: doc ? doc.edges.length : 0,
    groups: doc ? doc.subs.length : 0,
  };
}

// uzantı yoksa .svg eklenir: model "docs/akis" yazsa da dosya SVG olur.
function normalizeTarget(raw, fallbackName) {
  const rel = String(raw == null ? '' : raw).trim();
  if (!rel) return path.posix.join(DIR_DEFAULT.join('/'), fallbackName);
  return /\.svg$/i.test(rel) ? rel : rel + '.svg';
}

// makeTool — yazma kapıları (koordinasyon) agent.js'ten enjekte edilir: kilit
// mantığı TEK yerde (agent.js) kalır, bu modül onu taklit etmez.
function makeTool({ coordBeginWrite, writeNote }) {
  return async function diagramTool(a, ctx, fail) {
    if (ctx.mode === 'plan') {
      return fail('PLAN modunda dosya yazılamaz (yalnız okuma). Şemayı cevabınıza ```mermaid bloğu olarak koyun — sohbette çizilir.');
    }
    const built = build(a.code, { title: a.title });
    if (!built.ok) return fail(built.error + ' Kaynağı düzeltip yeniden çağırın.');

    const rel = normalizeTarget(a.save_path || a.path, built.name);
    let abs = '';
    try {
      abs = ctx.sandbox.resolve(rel);
    } catch (e) {
      return fail(`yol reddedildi: ${String((e && e.message) || e)}`);
    }
    const outRel = ctx.sandbox.rel(abs);
    const gate = coordBeginWrite(ctx, [outRel], 'diagram');
    if (gate.blocked) {
      return { display: `${outRel} — başka ajan tutuyor, YAZILMADI`, output: gate.blocked, isError: true };
    }
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    const existed = await fsp.stat(abs).then(() => true).catch(() => false);
    await fsp.writeFile(abs, built.svg, 'utf8');
    writeNote(ctx, [outRel], 'diagram');

    const kb = Math.round(Buffer.byteLength(built.svg, 'utf8') / 1024);
    return {
      display: `${outRel} yazıldı · ${built.nodes} düğüm / ${built.edges} kenar · ${kb} KB`,
      output: [
        `Şema çizildi ve yazıldı: ${outRel}${existed ? ' (üzerine yazıldı)' : ' (yeni dosya)'}.`,
        `  ${built.nodes} düğüm · ${built.edges} kenar · ${built.groups} grup · ${kb} KB bağımsız SVG.`,
        built.title ? `  başlık: ${built.title}` : '',
        '',
        'SVG kendi stilini ve tema değişkenlerini içinde taşır: dosyayı doğrudan açabilir, markdown/README içine ',
        'gömebilir ya da kullanıcıya yol olarak verebilirsiniz. Aynı şemayı sohbette de göstermek isterseniz ',
        'kaynağı bir ```mermaid bloğuna koyun.',
      ].filter(Boolean).join('\n'),
      isError: false,
    };
  };
}

module.exports = { build, makeTool, normalizeTarget, DIR_DEFAULT, MAX_SVG_BYTES, DEFAULT_NAME };
