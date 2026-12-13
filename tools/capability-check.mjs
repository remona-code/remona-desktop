#!/usr/bin/env node
// Model yetenek bayrakları + tek ön ayar tablosu denetimi (ağsız, Electron'suz).
//
// KAPSAM (B3):
//   · üç durumlu yetenek normalizasyonu (true / false / null = bilinmiyor)
//   · kaynak sırası: capabilities → düz bayraklar → sağlayıcı varsayılanı → null
//   · araç kapısı: caps.tools === false → HİÇ şema gönderilmez
//   · görsel kapısı: caps.vision === false → görsel kabul edilmez
//   · istem metni yalnız KISITLARI yazar
//   · model seçici rozetleri
//   · ÖN AYAR ↔ İZİN KAPSAMI: presets.js'teki her çekirdek araç, o modun izin
//     kurallarında reddedilmiyor olmalı (iki liste sessizce ayrışmasın)
//
// NEGATİF TEST: `caps.tools === false` varken şema listesi boş DEĞİLSE düşer;
// `vision === false` varken görsel kabul edilirse düşer.

'use strict';

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const C = require(path.join(appDir, 'providers', 'capabilities.js'));
const PR = require(path.join(appDir, 'providers', 'presets.js'));
const P = require(path.join(appDir, 'providers', 'permission.js'));
const A = require(path.join(appDir, 'providers', 'agent.js'));

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

// ── 1. üç durumlu normalizasyon ─────────────────────────────────────────────

{
  const none = C.normalizeCapabilities({});
  check('normalize: boş modelde tools null', none.tools === null, String(none.tools));
  check('normalize: boş modelde vision null', none.vision === null, String(none.vision));
  check('normalize: boş modelde context null', none.context === null, String(none.context));

  // "Bilinmiyor" ≠ "yok": kapılar açık kalmalı.
  check('kapı: bilinmeyen tools ENGELLEMEZ', C.toolsAllowed(none) === true);
  check('kapı: bilinmeyen vision ENGELLEMEZ', C.acceptsImages(none) === true);

  const off = C.normalizeCapabilities({ toolCall: false, vision: false });
  check('normalize: toolCall:false → tools false', off.tools === false, String(off.tools));
  check('normalize: vision:false → vision false', off.vision === false, String(off.vision));
  check('kapı: tools:false ENGELLER', C.toolsAllowed(off) === false);
  check('kapı: vision:false ENGELLER', C.acceptsImages(off) === false);

  const on = C.normalizeCapabilities({ toolCall: true, vision: true, reasoning: true });
  check('normalize: true korunur', on.tools === true && on.vision === true && on.reasoning === true);
}

// ── 2. kaynak sırası ────────────────────────────────────────────────────────

{
  // 1) capabilities nesnesi düz bayrağı EZER.
  const canonical = C.normalizeCapabilities({ toolCall: true, capabilities: { tools: false } });
  check('sıra: capabilities.tools > toolCall', canonical.tools === false, String(canonical.tools));

  // 2) düz bayrak sağlayıcı varsayılanını ezer.
  const direct = C.normalizeCapabilities({ vision: true }, { vision: false });
  check('sıra: model bayrağı > sağlayıcı varsayılanı', direct.vision === true, String(direct.vision));

  // 3) hiçbiri yoksa sağlayıcı varsayılanı geçerli.
  const fromDefaults = C.normalizeCapabilities({}, { tools: false });
  check('sıra: sağlayıcı varsayılanı kullanılır', fromDefaults.tools === false, String(fromDefaults.tools));

  // 4) capabilities.toolCall de okunur (bazı uçlar oraya yazıyor).
  const nested = C.normalizeCapabilities({ capabilities: { toolCall: false } });
  check('sıra: capabilities.toolCall okunur', nested.tools === false, String(nested.tools));
}

// ── 3. bağlam penceresi ─────────────────────────────────────────────────────

{
  const ctx = C.normalizeCapabilities({ ctx: 200000 });
  check('bağlam: ctx sayıya çevrilir', ctx.context === 200000, String(ctx.context));

  const tiny = C.normalizeCapabilities({ ctx: 100 });
  check('bağlam: anlamsız küçük değer null', tiny.context === null, String(tiny.context));

  const fromCaps = C.normalizeCapabilities({ capabilities: { context: 128000 }, ctx: 32000 });
  check('bağlam: capabilities.context öncelikli', fromCaps.context === 128000, String(fromCaps.context));
}

// ── 4. istem metni yalnız kısıtları yazar ───────────────────────────────────

{
  const free = C.capabilitiesText(C.normalizeCapabilities({ toolCall: true, vision: true, reasoning: true }));
  check('istem: kısıt yoksa metin boş', free === '', JSON.stringify(free));

  const blocked = C.capabilitiesText(C.normalizeCapabilities({ toolCall: false }));
  check('istem: araç yokluğu yazılır', /ARAÇ ÇAĞIRAMAZ/.test(blocked), blocked);
  check('istem: "yaptım deme" uyarısı var', /yaptım/.test(blocked), blocked);

  const noVision = C.capabilitiesText(C.normalizeCapabilities({ vision: false }));
  check('istem: görsel yokluğu yazılır', /GÖRSEL OKUYAMAZ/.test(noVision), noVision);

  const bigCtx = C.capabilitiesText(C.normalizeCapabilities({ ctx: 128000 }));
  check('istem: bağlam penceresi yazılır', /128k/.test(bigCtx), bigCtx);
}

// ── 5. model seçici rozetleri ───────────────────────────────────────────────

{
  const chips = C.capabilityChips(C.normalizeCapabilities({ toolCall: false, vision: true, fim: true }));
  const kinds = chips.map((c) => c.kind);
  check('rozet: araç yok', kinds.includes('no-tools'), kinds.join(','));
  check('rozet: görsel var', kinds.includes('vision'), kinds.join(','));
  check('rozet: FIM', kinds.includes('fim'), kinds.join(','));
  check('rozet: kısıt yoksa boş', C.capabilityChips(C.normalizeCapabilities({})).length === 0);
}

// ── 6. araç şeması kapısı (NEGATİF TEST) ────────────────────────────────────

{
  const normal = A.toolNamesForMode('ask');
  check('şema: yetenek bilinmiyorken araçlar sunulur', normal.length > 5, normal.length);

  const blocked = A.toolNamesForMode('ask', { caps: { tools: false } });
  // NEGATİF: burada uzunluk 0 olmalı. Eskiden `core` boşaltılıyordu ama
  // web_search/browser/skill/memory hâlâ ekleniyordu — kapı yarıktı.
  check('şema: tools:false → HİÇ şema yok', blocked.length === 0, blocked.join(','));

  const explicitTrue = A.toolNamesForMode('ask', { caps: { tools: true } });
  check('şema: tools:true davranışı değiştirmez', explicitTrue.length === normal.length, explicitTrue.length);

  const schemas = A.schemasForMode('ask', { caps: { tools: false } });
  check('şema: şema listesi de boş', schemas.length === 0, schemas.length);
}

// ── 7. ön ayar tablosu ↔ izin kuralları kapsamı ─────────────────────────────
//
// BU BÖLÜM ASIL KAPIDIR: iki liste ayrışırsa (bir moda araç eklenir, izin
// kuralı unutulur) burada düşer.

{
  const benignResource = (tool) => {
    if (tool === 'bash') return P.shellResource('ls');     // salt-okunur → ['readonly']
    if (tool === 'glob' || tool === 'grep' || tool === 'list_dir') return ['src'];
    if (tool === 'list_mcp_resources') return ['srv'];
    if (tool === 'read_mcp_resource') return ['srv:res'];
    if (tool === 'question' || tool === 'todo' || tool === 'skill' || tool === 'memory' || tool === 'finish') return ['*'];
    if (tool === 'diagnostics') return ['src/a.js'];
    return ['src/a.js'];
  };

  for (const mode of PR.MODES) {
    const core = PR.toolsForMode(mode);
    for (const tool of core) {
      const action = P.actionForTool(tool);
      const resources = benignResource(tool);
      const d = P.decide({ action, resources }, P.rulesForMode(mode), []);
      check(
        `kapsam: ${mode}/${tool} izin kurallarında reddedilmiyor`,
        d.effect !== 'deny',
        `effect=${d.effect} action=${action} res=${resources.join(',')}`,
      );
    }
  }

  // Plan modu sözleşmesi: yazan araç YOK, kabuk VAR, salt-okunur kabuk geçer.
  const plan = PR.toolsForMode('plan');
  check('plan: yazma araçları yok', !plan.includes('write_file') && !plan.includes('edit_file') && !plan.includes('patch'), plan.join(','));
  check('plan: kabuk var', plan.includes('bash'), plan.join(','));
  check('plan: salt-okunur kabuk izinli', P.shellGate('ls', { mode: 'plan' }).effect === 'allow');
  check('plan: yazan kabuk reddedilir', P.shellGate('git commit -m x', { mode: 'plan' }).effect === 'deny');

  // build sözleşmesi: kabuk YOK (reMona'nın bugünkü davranışı korunur).
  check('build: kabuk yok', !PR.toolsForMode('build').includes('bash'), PR.toolsForMode('build').join(','));

  // presets çekirdeği gerçekten sunulan listeye giriyor mu?
  for (const mode of PR.MODES) {
    const surfaced = A.toolNamesForMode(mode);
    const missing = PR.toolsForMode(mode).filter((t) => !surfaced.includes(t));
    check(`sunum: ${mode} çekirdeği tam yüzeye çıkıyor`, missing.length === 0, missing.join(','));
  }

  // writesForMode: B17 (boş yama) denetiminin dayanağı.
  check('yazma: plan modunda yazan araç yok', PR.writesForMode('plan').length === 0, PR.writesForMode('plan').join(','));
  check('yazma: build modunda üç yazan araç var', PR.writesForMode('build').length === 3, PR.writesForMode('build').join(','));

  // toolAllowedInMode: yürütücünün son savunması.
  check('mod kapısı: plan write_file reddeder', PR.toolAllowedInMode('write_file', 'plan') === false);
  check('mod kapısı: build bash reddeder', PR.toolAllowedInMode('bash', 'build') === false);
  check('mod kapısı: ask bash kabul eder', PR.toolAllowedInMode('bash', 'ask') === true);
}

// ── 8. KURAL katmanı (dördüncü kaynak) ──────────────────────────────────────
//
// `providers/model-rules.js` çözümü `normalizeCapabilities(model, defaults,
// ruleSpec)` üçüncü argümanı olarak girer. Sıra: kayıt → kural → sağlayıcı
// varsayılanı. Bu blok o sırayı ve "kural susuyorsa hiçbir şey değişmez"
// güvencesini ölçer — kural katmanı bir gün ters çevrilirse burada düşer.
{
  const ruleSpec = {
    properties: {
      supportsToolCall: false,
      contextWindow: 8192,
      inputFormat: { supportsImage: false, supportsPdf: true, supportsVideo: true },
    },
    optionSpecs: { reasoningLevel: { values: ['low', 'high'] } },
  };

  // Kayıt SUSUYOR → kural konuşur.
  const fromRule = C.normalizeCapabilities({ id: 'x' }, null, ruleSpec);
  check('kural: araç kapalı bildirildi', fromRule.tools === false, String(fromRule.tools));
  check('kural: görsel kapalı', fromRule.vision === false);
  check('kural: PDF açık', fromRule.pdf === true);
  check('kural: video açık', fromRule.video === true);
  check('kural: bağlam penceresi', fromRule.context === 8192);
  check('kural: seviye listesi → reasoning true', fromRule.reasoning === true);

  // Kayıt KONUŞUYOR → kayıt kazanır (kural daha genel bilgidir).
  const record = C.normalizeCapabilities(
    { id: 'x', capabilities: { tools: true, vision: true, context: 200000 } },
    null,
    ruleSpec,
  );
  check('sıra: kayıt kuralı ezer (tools)', record.tools === true);
  check('sıra: kayıt kuralı ezer (vision)', record.vision === true);
  check('sıra: kayıt kuralı ezer (context)', record.context === 200000);

  // Kural YOK → davranış eskisiyle aynı (geriye dönük güvence).
  const noRule = C.normalizeCapabilities({ id: 'x' }, null, null);
  check('kural yok: hiçbir bayrak zorlanmaz', noRule.tools === null && noRule.vision === null);
  check('kural yok: bağlam null', noRule.context === null);
  check('kural yok: reasoning null', noRule.reasoning === null);

  // Kural SUSUYOR (boş seviye listesi) → reasoning null, false DEĞİL.
  const silent = C.normalizeCapabilities({ id: 'x' }, null, { optionSpecs: { reasoningLevel: { values: [] } } });
  check('kural: boş seviye listesi "bilgi yok"', silent.reasoning === null);
  check('kural: boş seviye listesi kısıtlamaz', C.toolsAllowed(silent) === true && C.acceptsImages(silent) === true);

  // Sağlayıcı varsayılanı EN SONA düşer: kural onu ezer.
  const defs = C.normalizeCapabilities({ id: 'x' }, { vision: true, tools: true }, ruleSpec);
  check('sıra: kural sağlayıcı varsayılanını ezer', defs.vision === false && defs.tools === false);

  // Anlamsız bağlam (0/negatif) yok sayılır, alt sınır 1024.
  const bad = C.normalizeCapabilities({ id: 'x' }, null, { properties: { contextWindow: 12 } });
  check('kural: anlamsız bağlam yok sayılır', bad.context === null);

  // Bozuk kural nesnesi çökertmez (dış veri gibi davranılır).
  const broken = C.normalizeCapabilities({ id: 'x' }, null, { properties: 'nope', optionSpecs: [] });
  check('kural: bozuk nesne çökertmez', broken.tools === null && broken.reasoning === null);
}

// ── rapor ───────────────────────────────────────────────────────────────────

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (!r.ok) console.log(`FAIL ${r.name}${r.detail ? ' → ' + r.detail : ''}`);
}
console.log(`\n=== capability-check === ${results.length - failed.length}/${results.length} geçti`);
if (failed.length) {
  console.log(`${failed.length} iddia düştü.`);
  process.exit(1);
}
