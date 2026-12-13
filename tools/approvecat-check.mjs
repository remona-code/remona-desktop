#!/usr/bin/env node
// Onay kategorisi bazlı otomatik onay denetimi (ağsız, Electron'suz).
//
// KAPSAM (B10):
//   · üç kategori (edits / terminal / mcp) ve araç→kategori eşlemesi
//   · varsayılan KAPALI; yalnız `true` açar
//   · allow/deny kararı kategori tarafından DEĞİŞTİRİLMEZ
//   · DENY kuralı eşleşirse kategori açık olsa bile ask kalır
//   · hassas dosya hedefi her zaman ask kalır
//   · plan modunda düzenleme kategorisi otomatik onaylanmaz
//   · kategori listeleri permission.js'in kaynak listeleriyle ayrışmaz
//
// NEGATİF TEST: DENY eşleşirken otomatik onay verilirse düşer; hassas hedefte
// onay verilirse düşer; ayar bozukken kategori açık sayılırsa düşer.

'use strict';

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const AC = require(path.join(appDir, 'providers', 'approvecat.js'));
const P = require(path.join(appDir, 'providers', 'permission.js'));

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

// ── 1. ayar normalizasyonu ──────────────────────────────────────────────────

{
  const off = AC.normalizeSettings(undefined);
  check('ayar: boş ayarda üç kategori kapalı', AC.CATEGORIES.every((k) => off[k] === false));
  check('ayar: açık kategori sayısı 0', AC.enabledCount(off) === 0);

  // Yalnız `true` açar: "1", "evet", 1 gibi değerler kapalı sayılır.
  const weird = AC.normalizeSettings({ edits: 1, terminal: 'true', mcp: true });
  check('ayar: sayı/metin açmaz', weird.edits === false && weird.terminal === false);
  check('ayar: gerçek true açar', weird.mcp === true);
  check('ayar: kısmi ayar diğerlerini kapatmaz', AC.enabledCount({ edits: true }) === 1);

  const rows = AC.describe({ terminal: true });
  check('ayar: describe üç satır', rows.length === 3, rows.length);
  check('ayar: describe etiketleri Türkçe', rows[0].label === 'Düzenlemeler' && rows[1].label === 'Terminal');
  check('ayar: describe durumu yansıtır', rows[1].enabled === true && rows[0].enabled === false);
  check('ayar: her satırın açıklaması var', rows.every((r) => typeof r.description === 'string' && r.description.length > 10));
}

// ── 2. araç → kategori ──────────────────────────────────────────────────────

{
  check('kategori: write_file → edits', AC.categoryForTool('write_file') === 'edits');
  check('kategori: edit_file → edits', AC.categoryForTool('edit_file') === 'edits');
  check('kategori: patch → edits', AC.categoryForTool('patch') === 'edits');
  check('kategori: diagram → edits', AC.categoryForTool('diagram') === 'edits');
  check('kategori: generate_image → edits', AC.categoryForTool('generate_image') === 'edits');
  check('kategori: bash → terminal', AC.categoryForTool('bash') === 'terminal');
  check('kategori: shell → terminal', AC.categoryForTool('shell') === 'terminal');
  check('kategori: mcp__sunucu__araç → mcp', AC.categoryForTool('mcp__chrome__click') === 'mcp');
  check('kategori: MCP öneki edits\'ten önce gelir', AC.categoryForTool('mcp__x__patch') === 'mcp');
  check('kategori: read_file kategorisiz', AC.categoryForTool('read_file') === null);
  check('kategori: grep kategorisiz', AC.categoryForTool('grep') === null);
  check('kategori: boş ad kategorisiz', AC.categoryForTool('') === null);
  check('kategori: undefined kategorisiz', AC.categoryForTool(undefined) === null);
}

// ── 3. karar: izinli/ret değişmez ───────────────────────────────────────────

{
  const all = { edits: true, terminal: true, mcp: true };

  const allow = AC.autoApprove({ tool: 'write_file', effect: 'allow', settings: all });
  check('karar: allow korunur', allow.effect === 'allow' && allow.auto === false);

  const deny = AC.autoApprove({ tool: 'bash', effect: 'deny', settings: all });
  check('karar: deny korunur', deny.effect === 'deny' && deny.auto === false, deny.effect);
}

// ── 4. karar: kategori kapalı vs açık ───────────────────────────────────────

{
  const closed = AC.autoApprove({ tool: 'write_file', effect: 'ask', settings: {} });
  check('karar: kapalı kategori ask kalır', closed.effect === 'ask' && closed.auto === false);
  check('karar: kapalı sebebi yazılır', /kapalı/.test(closed.reason), closed.reason);

  const open = AC.autoApprove({ tool: 'write_file', effect: 'ask', settings: { edits: true } });
  check('karar: açık kategori allow olur', open.effect === 'allow' && open.auto === true);
  check('karar: açık karar kategorisini bildirir', open.category === 'edits');
  check('karar: açık sebebi etiketi taşır', /Düzenlemeler/.test(open.reason), open.reason);

  // Kategori izolasyonu: edits açıkken terminal kapalı kalır.
  const term = AC.autoApprove({ tool: 'bash', effect: 'ask', settings: { edits: true } });
  check('karar: edits açıkken bash ask kalır', term.effect === 'ask' && term.auto === false);

  const mcp = AC.autoApprove({ tool: 'mcp__a__b', effect: 'ask', settings: { mcp: true } });
  check('karar: mcp açıkken mcp allow olur', mcp.effect === 'allow' && mcp.category === 'mcp');

  const none = AC.autoApprove({ tool: 'read_file', effect: 'ask', settings: { edits: true } });
  check('karar: kategorisiz araç etkilenmez', none.effect === 'ask' && none.auto === false);
}

// ── 5. güvenlik kapıları kategoriyi aşamaz ─────────────────────────────────

{
  const all = { edits: true, terminal: true, mcp: true };

  const denyRule = AC.autoApprove({
    tool: 'bash', effect: 'ask', settings: all, denyRules: [{ action: 'bash', resource: '*', effect: 'deny' }],
  });
  check('güvenlik: DENY kuralı otomatik onayı engeller', denyRule.effect === 'ask' && denyRule.auto === false);
  check('güvenlik: DENY sebebi yazılır', /ret kuralı/.test(denyRule.reason), denyRule.reason);

  const sens = AC.autoApprove({ tool: 'write_file', effect: 'ask', settings: all, sensitive: '.env' });
  check('güvenlik: hassas dosya ask kalır', sens.effect === 'ask' && sens.auto === false);
  check('güvenlik: hassas hedef sebebe yazılır', /\.env/.test(sens.reason), sens.reason);

  const plan = AC.autoApprove({ tool: 'edit_file', effect: 'ask', settings: all, mode: 'plan' });
  check('güvenlik: plan modunda düzenleme onaylanmaz', plan.effect === 'ask' && plan.auto === false);

  const planMcp = AC.autoApprove({ tool: 'mcp__a__b', effect: 'ask', settings: all, mode: 'plan' });
  check('güvenlik: plan modu mcp kategorisini kilitlemez', planMcp.effect === 'allow');

  const build = AC.autoApprove({ tool: 'write_file', effect: 'ask', settings: all, mode: 'build' });
  check('güvenlik: build modunda düzenleme onaylanır', build.effect === 'allow');
}

// ── 6. store yaması ─────────────────────────────────────────────────────────

{
  const patch = AC.toStorePatch('edits', true);
  check('yama: bilinen kategori yaması üretir', !!patch && patch[AC.SETTINGS_KEY].edits === true);
  check('yama: boolean olmayan değer reddedilir', AC.toStorePatch('edits', 'yes') === null);
  check('yama: bilinmeyen kategori reddedilir', AC.toStorePatch('network', true) === null);
  check('yama: anahtar tek kaynaktan', AC.SETTINGS_KEY === 'auto_approve');
}

// ── 7. permission.js listeleriyle uyum ──────────────────────────────────────

{
  // Yazma ailesi: permission.js'in WRITE_ACTIONS'ı ile approvecat'in EDIT_TOOLS
  // kümesi aynı olmalı — biri değişip diğeri unutulursa kategori sessizce
  // kapsam dışı kalır.
  const writeActions = P.WRITE_ACTIONS || [];
  check('uyum: WRITE_ACTIONS dışa açık', Array.isArray(writeActions) && writeActions.length > 0);
  const missing = writeActions.filter((t) => !AC.EDIT_TOOLS.has(t));
  check('uyum: her yazma aracı edits kategorisinde', missing.length === 0, missing.join(','));
  const extra = [...AC.EDIT_TOOLS].filter((t) => !writeActions.includes(t));
  check('uyum: edits kategorisinde fazladan araç yok', extra.length === 0, extra.join(','));

  const shellActions = P.SHELL_ACTIONS || [];
  check('uyum: SHELL_ACTIONS dışa açık', Array.isArray(shellActions) && shellActions.length > 0);
  const shellMissing = shellActions.filter((t) => !AC.TERMINAL_TOOLS.has(t));
  check('uyum: her kabuk aracı terminal kategorisinde', shellMissing.length === 0, shellMissing.join(','));
}

// ── rapor ───────────────────────────────────────────────────────────────────

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (!r.ok) console.log(`FAIL ${r.name}${r.detail ? ' → ' + r.detail : ''}`);
}
console.log(`\n=== approvecat-check === ${results.length - failed.length}/${results.length} geçti`);
if (failed.length) {
  console.log(`${failed.length} iddia düştü.`);
  process.exit(1);
}
