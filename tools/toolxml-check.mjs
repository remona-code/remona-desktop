#!/usr/bin/env node
// Metin içi araç çağrısı (XML/JSON) geri düşüşü denetimi (ağsız, Electron'suz).
//
// KAPSAM (B4):
//   · üç biçim: <tool name="…">{json}</tool>, ```tool```, ```json```
//   · ad güvenliği: kabuk/URL enjeksiyonu anlamsız (yalnız [A-Za-z0-9_.:-])
//   · bozuk JSON → YAPILANDIRILMIŞ HATA (koşu ölmez)
//   · "çağrı yok" ile "çağrı var ama bozuk" AYRIMI
//   · tur başına TEK çağrı
//   · sonuç `TOOL RESULT` bloğu olarak metne döner (tool rolü YOK)
//   · istem sözleşmesi yalnız tools:false iken
//
// NEGATİF TEST: bozuk JSON "found:false" dönerse düşer (model düzeltme şansını
// kaybederdi); ad doğrulanmazsa `rm -rf` gibi adlar geçerdi.

'use strict';

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const T = require(path.join(appDir, 'providers', 'toolxml.js'));

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

// ── 1. biçim: <tool name="…"> ───────────────────────────────────────────────

{
  const r = T.extractToolCall('Şunu okuyayım.\n<tool name="read_file">{"path":"src/a.js"}</tool>');
  check('tag: bulundu', r.found === true && r.ok === true, JSON.stringify(r).slice(0, 120));
  check('tag: ad doğru', r.name === 'read_file', String(r.name));
  check('tag: argüman doğru', r.args && r.args.path === 'src/a.js', JSON.stringify(r.args));
  check('tag: biçim etiketi', r.format === 'tag', String(r.format));

  const nested = T.extractToolCall('<tool name="bash">{"command":"ls -la","timeout_s":5}</tool>');
  check('tag: çok alanlı argüman', nested.args && nested.args.command === 'ls -la' && nested.args.timeout_s === 5, JSON.stringify(nested.args));

  // Girintili JSON da geçerli.
  const pretty = T.extractToolCall('<tool name="edit_file">\n  {"path": "a.js",\n   "old_string": "x"}\n</tool>');
  check('tag: girintili JSON', pretty.ok === true && pretty.args.path === 'a.js', JSON.stringify(pretty.args));

  // Tek tırnaklı öznitelik.
  const sq = T.extractToolCall("<tool name='glob'>{\"pattern\":\"**/*.js\"}</tool>");
  check('tag: tek tırnaklı öznitelik', sq.ok === true && sq.name === 'glob', JSON.stringify(sq).slice(0, 80));
}

// ── 2. biçim: ```tool ve ```json ────────────────────────────────────────────

{
  const fence = T.extractToolCall('Deneyeceğim:\n```tool\n{"name":"grep","pattern":"TODO","path":"src"}\n```');
  check('fence: bulundu', fence.found === true && fence.ok === true, fence.error || '');
  check('fence: ad doğru', fence.name === 'grep', String(fence.name));
  check('fence: args alt nesnesi yoksa kalan alanlar kullanılır', fence.args && fence.args.pattern === 'TODO', JSON.stringify(fence.args));

  const json = T.extractToolCall('```json\n{"tool":"read_file","args":{"path":"b.js"}}\n```');
  check('json: bulundu', json.found === true && json.ok === true, json.error || '');
  check('json: args nesnesi okunur', json.args && json.args.path === 'b.js', JSON.stringify(json.args));

  const alt = T.extractToolCall('```json\n{"tool_name":"list_dir","path":"src"}\n```');
  check('json: tool_name eşanlamlısı', alt.ok === true && alt.name === 'list_dir', String(alt.name));

  // Sıradan kod bloğu araç çağrısı SAYILMAZ.
  const code = T.extractToolCall('```js\nconst x = 1;\n```');
  check('fence: sıradan kod bloğu çağrı değil', code.found === false, JSON.stringify(code));

  // Ad alanı olmayan ```tool bloğu sessizce atlanır (örnek blok olabilir).
  const nameless = T.extractToolCall('```tool\n{"foo":"bar"}\n```');
  check('fence: adsız tool bloğu atlanır', nameless.found === false, JSON.stringify(nameless));
}

// ── 3. bozuk çağrı: found:true, ok:false (NEGATİF TEST) ─────────────────────

{
  const bad = T.extractToolCall('<tool name="edit_file">{"path": "a.js",}</tool>');
  check('bozuk: found true', bad.found === true, JSON.stringify(bad).slice(0, 80));
  check('bozuk: ok false', bad.ok === false, String(bad.ok));
  check('bozuk: yapılandırılmış hata var', typeof bad.error === 'string' && bad.error.length > 0, bad.error);
  check('bozuk: ad korunur (modele söylenir)', bad.name === 'edit_file', String(bad.name));

  const noName = T.extractToolCall('<tool>{"path":"a.js"}</tool>');
  check('bozuk: adsız tag hata verir', noName.found === true && noName.ok === false, noName.error);

  const jsonNoName = T.extractToolCall('```json\n{"path":"a.js"}\n```');
  check('bozuk: ad alanı olmayan json hata verir', jsonNoName.found === true && jsonNoName.ok === false, jsonNoName.error);
}

// ── 4. ad güvenliği ─────────────────────────────────────────────────────────

{
  check('ad: normal ad geçer', T.safeName('read_file') === 'read_file');
  check('ad: mcp adı geçer', T.safeName('mcp__zotero__search_library') === 'mcp__zotero__search_library');
  check('ad: boşluklu ad reddedilir', T.safeName('rm -rf /') === '', T.safeName('rm -rf /'));
  check('ad: kabuk ikamesi reddedilir', T.safeName('$(whoami)') === '', T.safeName('$(whoami)'));
  check('ad: tırnak/köşeli parantez reddedilir', T.safeName('a"><script>') === '', T.safeName('a"><script>'));
  check('ad: aşırı uzun ad reddedilir', T.safeName('a'.repeat(200)) === '');

  const evil = T.extractToolCall('<tool name="read_file; rm -rf /">{"path":"a"}</tool>');
  check('ad: enjeksiyonlu tag reddedilir', evil.found === true && evil.ok === false, JSON.stringify(evil).slice(0, 90));
}

// ── 5. çağrı yok ────────────────────────────────────────────────────────────

{
  check('yok: düz metin', T.extractToolCall('Merhaba, dosyayı okudum.').found === false);
  check('yok: boş metin', T.extractToolCall('').found === false);
  check('yok: null', T.extractToolCall(null).found === false);
  check('yok: yarım tag', T.extractToolCall('<tool name="read_file">{"path":"a"}').found === false);
}

// ── 6. sonuç biçimi ─────────────────────────────────────────────────────────

{
  const ok = T.formatToolResult('read_file', { output: 'dosya içeriği', isError: false });
  check('sonuç: TOOL RESULT başlığı', /^TOOL RESULT \(read_file\)/.test(ok), ok.split('\n')[0]);
  check('sonuç: gövde korunur', /dosya içeriği/.test(ok));
  check('sonuç: kod bloğu ile sarılır', /```text/.test(ok));

  const err = T.formatToolResult('bash', { output: 'patladı', isError: true });
  check('sonuç: hata işareti', /HATA/.test(err), err.split('\n')[0]);

  const long = T.formatToolResult('read_file', { output: 'x'.repeat(20000) });
  check('sonuç: uzun çıktı kesilir', /kısaltıldı/.test(long), long.slice(-80));
  check('sonuç: kesme sınırı aşılmaz', long.length < 20000, long.length);

  const te = T.formatToolError('edit_file', 'argümanlar JSON değil');
  check('hata: TOOL ERROR başlığı', /^TOOL ERROR \(edit_file\)/.test(te), te.split('\n')[0]);
  check('hata: modele yeniden deneme söylenir', /yeniden dene/.test(te), te.slice(-60));
}

// ── 7. gösterimden çağrıyı çıkarma ─────────────────────────────────────────

{
  const s1 = T.stripToolSyntax('Dosyayı okuyorum.\n<tool name="read_file">{"path":"a.js"}</tool>');
  check('gösterim: tag çıkarılır', !/<tool/.test(s1), s1);
  check('gösterim: metin korunur', /Dosyayı okuyorum/.test(s1), s1);

  const s2 = T.stripToolSyntax('Bakıyorum:\n```tool\n{"name":"grep","pattern":"x"}\n```');
  check('gösterim: fence çıkarılır', !/```tool/.test(s2), s2);

  const s3 = T.stripToolSyntax('Sadece metin.');
  check('gösterim: çağrısız metin aynen döner', s3 === 'Sadece metin.', s3);
}

// ── 8. devreye girme koşulu ────────────────────────────────────────────────

{
  check('koşul: tools:false → devrede', T.shouldUse({ tools: false }) === true);
  check('koşul: tools:true → devre dışı', T.shouldUse({ tools: true }) === false);
  check('koşul: bilinmiyor → devre dışı', T.shouldUse({ tools: null }) === false);
  check('koşul: caps yok → devre dışı', T.shouldUse(null) === false);
}

// ── 9. istem sözleşmesi ────────────────────────────────────────────────────

{
  const c = T.xmlContract(['read_file', 'grep']);
  check('sözleşme: biçim örneği var', /<tool name="ARAÇ_ADI">/.test(c), 'yok');
  check('sözleşme: tek çağrı kuralı', /EN FAZLA BİR/.test(c), 'yok');
  check('sözleşme: araç listesi yazılır', /read_file, grep/.test(c), 'yok');
  check('sözleşme: listede TOOL RESULT anlatılır', /TOOL RESULT/.test(c), 'yok');
}

// ── rapor ───────────────────────────────────────────────────────────────────

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (!r.ok) console.log(`FAIL ${r.name}${r.detail ? ' → ' + r.detail : ''}`);
}
console.log(`\n=== toolxml-check === ${results.length - failed.length}/${results.length} geçti`);
if (failed.length) {
  console.log(`${failed.length} iddia düştü.`);
  process.exit(1);
}
