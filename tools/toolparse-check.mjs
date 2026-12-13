// toolparse.js doğrulama betiği.
//
//   node tools/toolparse-check.mjs [örnek-dosya]
//
// Örnek dosya verilmezse ekteki gerçek çekilmiş araç çağrısı (room.js yazma
// komutu) varsayılan konumdan okunur; yoksa yalnızca gömülü senaryolar koşar.

import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { splitEnvelopes, partialArgString, absorbTimeline, normalizeControlCards } = require(path.join(here, '..', 'renderer', 'toolparse.js'));

let failures = 0;
let checks = 0;
function check(name, cond, detail) {
  checks++;
  if (!cond) {
    failures++;
    console.error('FAIL  ' + name + (detail ? '\n      ' + detail : ''));
  } else {
    console.log('ok    ' + name);
  }
}

// ── Kontrol çağrıları (finish / subagents) ────────────────────────────────
// finish araç DEĞİLDİR: özeti nihai cevap metnidir. subagents ise kart
// çizmez (yerel akışta kartlarla temsil edilir).

{
  const segs = splitEnvelopes('<<<TOOL_CALL>>>\n{"name":"finish","arguments":{"summary":"Nihai cevap: üç klasör incelendi."}}\n<<<END_TOOL_CALL>>>');
  check('finish: araç parçası yok', !segs.some((s) => s.kind === 'tool'), JSON.stringify(segs));
  check('finish: özet metne döndü', segs.length === 1 && segs[0].kind === 'text' && segs[0].text === 'Nihai cevap: üç klasör incelendi.', JSON.stringify(segs));
  check('finish: controlHandled işareti', segs.controlHandled === true);
}

{
  const segs = splitEnvelopes('<<<TOOL_CALL>>>\n{"name":"finish","arguments":{"summary":{"src/engine":"kamera","src/entities":"oyuncu"}}}\n<<<END_TOOL_CALL>>>');
  const txt = segs.filter((s) => s.kind === 'text').map((s) => s.text).join('\n');
  check('finish: yapısal özet düzleşti', /src\/engine: kamera/.test(txt) && /src\/entities: oyuncu/.test(txt), txt);
}

{
  // Bozuk JSON (model set gibi nesne yazmış): metin kurtarılır, boş kalmaz.
  const segs = splitEnvelopes('<<<TOOL_CALL>>>\n{"name":"finish","arguments":{"summary":{"src/engine (4 dosya)","src/systems (7 dosya)"}, "mimari özet"}}\n<<<END_TOOL_CALL>>>');
  const txt = segs.filter((s) => s.kind === 'text').map((s) => s.text).join('\n');
  check('finish: bozuk özet kurtarıldı', /src\/engine \(4 dosya\)/.test(txt) && /mimari özet/.test(txt), txt);
}

{
  const segs = splitEnvelopes('<<<TOOL_CALL>>>\n{"name":"subagents","arguments":{"tasks":[{"title":"A","task":"a"}]}}\n<<<END_TOOL_CALL>>>');
  check('subagents: kart çizilmez', !segs.some((s) => s.kind === 'tool'), JSON.stringify(segs));
  check('subagents: metin sızmaz', !segs.some((s) => s.kind === 'text' && /subagents/i.test(s.text)), JSON.stringify(segs));
  check('subagents: controlHandled işareti', segs.controlHandled === true);
}

{
  // Kayıtlı çizelge temizliği: çekilen kopyadaki finish kartı metne döner,
  // subagents kartı düşer (kullanıcının gördüğü "boş kartlar" sorunu).
  const tl = [
    { kind: 'text', text: 'Görevi bölüyorum.' },
    { kind: 'tool', name: 'list_dir', args: '{"path":"src"}', status: 'ok' },
    { kind: 'tool', name: 'subagents', args: '{"tasks":[]}', status: 'ok' },
    { kind: 'tool', name: 'finish', args: '{"summary":"Mimari özet: engine, systems, entities."}', status: 'ok' },
  ];
  const changed = normalizeControlCards(tl);
  check('kayıt temizliği: değişiklik bildirildi', changed === true);
  check('kayıt temizliği: subagents düştü', !tl.some((p) => p.kind === 'tool' && p.name === 'subagents'), JSON.stringify(tl));
  check('kayıt temizliği: finish metne döndü', tl.some((p) => p.kind === 'text' && /Mimari özet/.test(p.text)), JSON.stringify(tl));
  check('kayıt temizliği: normal araç korundu', tl.some((p) => p.kind === 'tool' && p.name === 'list_dir'));
  check('kayıt temizliği: ikinci geçiş no-op', normalizeControlCards(tl) === false);
}

// ── Gömülü senaryolar ──────────────────────────────────────────────────────

{
  const segs = splitEnvelopes('önce\n<<<TOOL_CALL>>>\n{"name":"bash","arguments":{"command":"ls -la"}}\n<<<END_TOOL_CALL>>>\nsonra');
  check('düz blok: 3 parça', segs.length === 3, JSON.stringify(segs.map((s) => s.kind)));
  check('düz blok: ad bash', segs[1] && segs[1].name === 'bash');
  check('düz blok: args command', segs[1] && JSON.parse(segs[1].args).command === 'ls -la');
  check('düz blok: metin korunur', segs[0].text.includes('önce') && segs[2].text.includes('sonra'));
}

{
  const segs = splitEnvelopes('<<<TOOL_CALL>>>\n```json\n{"name":"edit_file","arguments":{"path":"a.txt","old_string":"x"}}\n```\n<<<END_TOOL_CALL>>>');
  check('çitli blok: ad edit_file', segs.length === 1 && segs[0].name === 'edit_file', JSON.stringify(segs));
  check('çitli blok: path', segs[0] && JSON.parse(segs[0].args).path === 'a.txt');
}

{
  const segs = splitEnvelopes('<<<<TOOL_CALL>>>>{"tool":"bash","command":"uname -m"}<<<<END_TOOL_CALL>>>>');
  check('4 parantez + düz yük', segs.length === 1 && segs[0].name === 'bash', JSON.stringify(segs));
  check('4 parantez + düz yük: args', segs[0] && JSON.parse(segs[0].args).command === 'uname -m');
}

{
  const segs = splitEnvelopes('<<<TOOL_CALL>>>\nbu JSON değil\n<<<END_TOOL_CALL>>>');
  check('bozuk blok metin kalır', segs.length === 1 && segs[0].kind === 'text' && segs[0].text.includes('bu JSON değil'));
}

{
  // Gerçek olay: model gövdenin sonuna fazladan '}' koydu (düz edit_file
  // yükü). Katı JSON.parse düşer; ilk dengeli nesne kurtarılmalı — aksi
  // hâlde kart yerine ham metin görünür ve araç çalıştırılamaz.
  const body = '{"name":"edit_file","new_string":"function f() {\\n  return { ok: true };\\n}","old_string":"if (room.hostId === socket.id) {","path":"server.js"}}';
  const segs = splitEnvelopes('<<<TOOL_CALL>>>\n' + body + '\n<<<END_TOOL_CALL>>>');
  check('fazladan } kurtarma: 1 araç', segs.length === 1 && segs[0].kind === 'tool' && segs[0].name === 'edit_file', JSON.stringify(segs.map((s) => s.kind)));
  let args = null;
  try { args = JSON.parse(segs[0].args); } catch (e) { /* aşağıda raporlanır */ }
  check('fazladan } kurtarma: path', args && args.path === 'server.js', segs[0] && segs[0].args);
  check('fazladan } kurtarma: süslü parantezli içerik korunur', args && args.new_string === 'function f() {\n  return { ok: true };\n}', JSON.stringify(args && args.new_string));
}

{
  // Aynı sürçme canlı akış emmesinde de karta dönüşmeli; metinler korunmalı.
  const text = 'öncesi\n<<<TOOL_CALL>>>\n{"name":"read_file","path":"a.js"}}\n<<<END_TOOL_CALL>>>\nsonrası';
  const r = absorbTimeline([{ kind: 'text', text }]);
  check('absorb: fazladan } kurtarma', r.changed && r.timeline.some((p) => p.kind === 'tool' && p.name === 'read_file'), JSON.stringify(r.timeline.map((p) => p.kind)));
  check('absorb: metinler korunur', r.timeline.filter((p) => p.kind === 'text').length === 2, JSON.stringify(r.timeline.map((p) => [p.kind, (p.text || '').slice(0, 10)])));
}

{
  const text = '<<<TOOL_CALL>>>\n{"name":"write_file","arguments":{"path":"a","content":"ya';
  const segs = splitEnvelopes(text);
  check('kapanmamış blok ham metin kalır', segs.length === 1 && segs[0].kind === 'text' && segs[0].text === text);
}

{
  const raw = '{"path":"content/x.js","content":"satır1\\nsatır2 \\"alıntı\\" \\u00e7 ok"}';
  const got = partialArgString(raw, 'content');
  check('partial: anahtar gövde içinde yanlış eşleşmez', got.found && got.complete);
  check('partial: unescape doğru', got.value === 'satır1\nsatır2 "alıntı" ç ok', JSON.stringify(got.value));
}

{
  const raw = '{"content":"abc\\u00';
  const got = partialArgString(raw, 'content');
  check('partial: yarım \\u tamamlanmamış sayılır', got.found && !got.complete && got.value === 'abc', JSON.stringify(got));
}

{
  const got = partialArgString('{"path":"a"}', 'content');
  check('partial: olmayan alan found=false', !got.found && got.value === '');
}

// ── Ek zarf biçimleri (modellerin kaçırdığı varyantlar) ───────────────────

{
  const segs = splitEnvelopes('bak:\n<tool_call>{"name":"bash","arguments":{"command":"ls -la"}}</tool_call>\nbitti');
  check('tek açılı <tool_call>', segs.length === 3 && segs[1].kind === 'tool' && segs[1].name === 'bash', JSON.stringify(segs.map((s) => s.kind)));
  check('tek açılı: args', segs[1] && JSON.parse(segs[1].args).command === 'ls -la');
}

{
  const segs = splitEnvelopes('<tool_calls>[{"name":"read_file","arguments":{"path":"a.js"}},{"name":"grep","arguments":{"pattern":"foo"}}]</tool_calls>');
  check('<tool_calls> dizisi: 2 araç', segs.length === 2 && segs[0].name === 'read_file' && segs[1].name === 'grep', JSON.stringify(segs.map((s) => s.kind)));
}

{
  const segs = splitEnvelopes('<tool_calls>\n<tool_call>{"name":"glob","arguments":{"pattern":"**/*.go"}}</tool_call>\n<tool_call>{"name":"list_dir","arguments":{"path":"."}}</tool_call>\n</tool_calls>');
  check('<tool_calls> çocukları: 2 araç', segs.length === 2 && segs[0].name === 'glob' && segs[1].name === 'list_dir', JSON.stringify(segs));
}

{
  const segs = splitEnvelopes('[TOOL_CALL]{"name":"grep","arguments":{"pattern":"TODO"}}[/TOOL_CALL]');
  check('[TOOL_CALL] biçimi', segs.length === 1 && segs[0].kind === 'tool' && segs[0].name === 'grep', JSON.stringify(segs));
}

{
  const segs = splitEnvelopes('<|tool_call|>{"name":"bash","arguments":{"command":"pwd"}}<|/tool_call|>');
  check('<|tool_call|> biçimi', segs.length === 1 && segs[0].kind === 'tool' && segs[0].name === 'bash', JSON.stringify(segs));
}

{
  const segs = splitEnvelopes('<TOOL_CALL>{"name":"bash","arguments":{"command":"id"}}</TOOL_CALL>');
  check('tek açılı BÜYÜK harf', segs.length === 1 && segs[0].kind === 'tool' && segs[0].name === 'bash', JSON.stringify(segs));
}

{
  // OpenAI sarmalı: {"type":"function","function":{...}} (id alanı yok sayılır)
  const segs = splitEnvelopes('<<<TOOL_CALL>>> {"tool_calls":[{"id":"call_1","type":"function","function":{"name":"edit_file","arguments":"{\\"path\\":\\"x.txt\\",\\"old_string\\":\\"a\\"}"}}]} <<<END_TOOL_CALL>>>');
  check('OpenAI sarmalı: 1 araç', segs.length === 1 && segs[0].name === 'edit_file', JSON.stringify(segs));
  check('OpenAI sarmalı: path', segs[0] && JSON.parse(segs[0].args).path === 'x.txt');
}

{
  // Zarf DIŞINDA araç-şekilli kod çiti (masaüstü yakalar; uzak uçlar ayıklamaz)
  const segs = splitEnvelopes('örn:\n```json\n{"tool_calls":[{"name":"write_file","arguments":{"path":"a.md","content":"merhaba"}}]}\n```\nson');
  check('çitli tool_calls: 1 araç', segs.length === 3 && segs[1].kind === 'tool' && segs[1].name === 'write_file', JSON.stringify(segs.map((s) => s.kind)));
}

{
  // Yanlış pozitif savunması: normal örnek JSON karta dönüşmemeli
  const segs = splitEnvelopes('işte örnek:\n```json\n{"foo":1,"bar":[2,3]}\n```\n');
  check('araç-şekilsiz çit metin kalır', segs.length === 1 && segs[0].kind === 'text', JSON.stringify(segs.map((s) => s.kind)));
}

{
  // Çit içine gömülü kanonik zarf yine bulunmalı
  const segs = splitEnvelopes('```json\n<<<TOOL_CALL>>>\n{"name":"bash","arguments":{"command":"ls"}}\n<<<END_TOOL_CALL>>>\n```');
  check('çit içindeki kanonik zarf: 1 araç', segs.some((s) => s.kind === 'tool' && s.name === 'bash'), JSON.stringify(segs.map((s) => s.kind)));
}

{
  // Kapanmamış XML zarfı (canlı akış) ham metin kalır
  const text = 'bak <tool_call>{"name":"bash","arguments":{"command":"ls"';
  const segs = splitEnvelopes(text);
  check('kapanmamış <tool_call> ham kalır', segs.length === 1 && segs[0].kind === 'text', JSON.stringify(segs));
}

// ── Çıplak (zarfsız) JSON yükü — canlı örnekte model tam bunu yaptı ───────

{
  const segs = splitEnvelopes('{"name":"bash","arguments":{"command":"ls -la"}}\n\nBu bir araç çağrısı biçimi.');
  check('çıplak JSON: 2 parça', segs.length === 2 && segs[0].kind === 'tool', JSON.stringify(segs.map((s) => s.kind)));
  check('çıplak JSON: ad/argüman', segs[0] && segs[0].name === 'bash' && JSON.parse(segs[0].args).command === 'ls -la');
  check('çıplak JSON: metin korunur', segs[1] && segs[1].text.includes('araç çağrısı biçimi'));
}

{
  const segs = splitEnvelopes('  {"tool_calls":[{"name":"glob","arguments":{"pattern":"*.go"}}]}\nson');
  check('çıplak tool_calls (girintili)', segs.length === 2 && segs[0].kind === 'tool' && segs[0].name === 'glob', JSON.stringify(segs.map((s) => s.kind)));
}

{
  // Yanlış pozitif savunması: cümle içinde geçen JSON karta dönüşmez
  const segs = splitEnvelopes('Yanıtta şöyle bir gövde var: {"name":"Ali","arguments":{"yaş":30}} ve bitti.');
  check('satır ortası JSON metin kalır', segs.length === 1 && segs[0].kind === 'text', JSON.stringify(segs.map((s) => s.kind)));
}

{
  // Araç-şekilsiz çıplak JSON (isim+argüman çifti yok) metin kalır
  const segs = splitEnvelopes('{"foo":1,"bar":[2,3]}\nson');
  check('araç-şekilsiz çıplak JSON metin kalır', segs.length === 1 && segs[0].kind === 'text', JSON.stringify(segs.map((s) => s.kind)));
}

{
  // Kapanmamış çıplak JSON (canlı akış) ham kalır
  const text = '{"name":"bash","arguments":{"command":"ls';
  const segs = splitEnvelopes(text);
  check('kapanmamış çıplak JSON ham kalır', segs.length === 1 && segs[0].kind === 'text', JSON.stringify(segs));
}

// ── absorbTimeline: canlı zaman çizelgesini emme ──────────────────────────

{
  const tl = [
    { kind: 'text', text: 'düşünüyorum…' },
    { kind: 'text', text: 'cevap:\n<tool_call>{"name":"bash","arguments":{"command":"ls"}}</tool_call>\nson' },
  ];
  const r = absorbTimeline(tl);
  check('absorb: changed', r.changed);
  check('absorb: sıra metin-araç-metin', r.timeline.map((p) => p.kind).join(',') === 'text,text,tool,text', JSON.stringify(r.timeline.map((p) => [p.kind, (p.text || p.name || '').slice(0, 12)])));
  check('absorb: kart notu', r.timeline[2].note && r.timeline[2].note.includes('yerel yürütme yok'));
  const r2 = absorbTimeline(r.timeline);
  check('absorb: ikinci kez değişmez (idempotent)', !r2.changed);
}

{
  const r = absorbTimeline([{ kind: 'reasoning', text: '<tool_call>{"name":"bash","arguments":{}}</tool_call>' }]);
  check('absorb: düşünce bloğuna dokunulmaz', !r.changed && r.timeline[0].kind === 'reasoning');
}

// ── Gerçek çekilmiş örnek (room.js yazma komutu) ───────────────────────────

const fixtureArg = process.argv[2];
const fixtureDefault = 'C:/Users/yasir/.zcode/tmp/paste-attachments/2026-10-02/pasted-text-20261002-232348-60c5f662.txt';
const fixture = fixtureArg || fixtureDefault;

if (existsSync(fixture)) {
  const sample = readFileSync(fixture, 'utf8');
  const text = 'İşte oda istemcisi:\n' + sample + '\nDosya hazır.';
  const segs = splitEnvelopes(text);
  check('gerçek örnek: 3 parça', segs.length === 3, JSON.stringify(segs.map((s) => s.kind)));
  const tool = segs.find((s) => s.kind === 'tool');
  check('gerçek örnek: write_file', tool && tool.name === 'write_file', tool && tool.name);
  let args = null;
  try { args = JSON.parse(tool.args); } catch (e) { /* aşağıda raporlanır */ }
  check('gerçek örnek: args JSON', !!args);
  check('gerçek örnek: path', args && args.path === 'public/js/room.js', args && args.path);
  check('gerçek örnek: content başı', args && args.content.startsWith('// ===== DuoBrowser'), args && args.content.slice(0, 40));
  check('gerçek örnek: content sonu', args && args.content.trimEnd().endsWith('});'),
    args && JSON.stringify(args.content.slice(-40)));
  check('gerçek örnek: içerik uzunluğu makul', args && args.content.length > 10000, args && args.content.length);

  // Yarım kalmış buffer'da ilerleyici çıkarma: kesilmiş raw üzerinde de
  // içeriğin bir kısmı görünmeli.
  if (tool) {
    const cut = tool.raw.slice(0, Math.floor(tool.raw.length * 0.6));
    const partial = partialArgString(cut, 'content');
    check('gerçek örnek: yarım buffer found+!complete', partial.found && !partial.complete, JSON.stringify({ found: partial.found, complete: partial.complete }));
    check('gerçek örnek: yarım buffer önizleme', partial.value.length > 1000 && partial.value.startsWith('// ===== DuoBrowser'), partial.value.length);
    const pathPart = partialArgString(cut, 'path');
    check('gerçek örnek: yarım buffer path tam', pathPart.found && pathPart.complete && pathPart.value === 'public/js/room.js');
  }
} else {
  console.log('not   gerçek örnek bulunamadı (atlandı): ' + fixture);
}

console.log('');
console.log(failures === 0 ? `TÜMÜ GEÇTİ (${checks} kontrol)` : `${failures}/${checks} KONTROL BAŞARISIZ`);
process.exit(failures === 0 ? 0 : 1);
