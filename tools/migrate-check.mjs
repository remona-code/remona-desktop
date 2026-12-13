#!/usr/bin/env node
// reMona — dış oturum/MCP içe aktarma kapısı (ağsız, Electron'suz).
//
// KAPSAM:
//   1) kaynak tespiti: JSONL oturumları, MCP ayarları, çalışma alanı kural dosyaları
//   2) JSONL ayrıştırma: bozuk satır SAYILIR, koşu ölmez
//   3) çift import engeli (provider + sourcePath kimliği)
//   4) MCP sunucu çıkarımı (mcpServers)
//   5) göç günlüğü: aynı anahtar iki kez yazılmaz
//   6) geri alma: YALNIZ içe alınanlar
//
// Kullanım: node tools/migrate-check.mjs

'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const M = require(path.join(appDir, 'providers', 'migrate.js'));

const results = [];
const check = (name, cond, detail) => results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-migrate-'));
const home = path.join(tmp, 'home');
const ws = path.join(tmp, 'ws');
const mk = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text, 'utf8'); };

// ── fikstür ─────────────────────────────────────────────────────────────────

const sessionsDir = path.join(home, '.agents', 'sessions');
const s1 = path.join(sessionsDir, 's1.jsonl');
mk(s1, [
  JSON.stringify({ type: 'user', timestamp: '2026-01-02T03:04:05.000Z', message: { role: 'user', content: 'Merhaba, bu projeyi incele' } }),
  JSON.stringify({ type: 'assistant', timestamp: '2026-01-02T03:04:09.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'İnceledim.' }, { type: 'tool_use', name: 'Read' }] } }),
].join('\n') + '\n');

const s2 = path.join(sessionsDir, 's2.jsonl');
mk(s2, ['{bozuk satır', '{"type":"user","message":{"role":"user","content":"ikinci oturum"}}', 'yine bozuk'].join('\n'));

const s3 = path.join(sessionsDir, 's3.jsonl');
mk(s3, '{}\n{bozuk\n');

const mcpFile = path.join(home, '.agents', 'mcp.json');
mk(mcpFile, JSON.stringify({
  mcpServers: { fs: { command: 'npx', args: ['-y', '@mcp/fs'], env: { KOK: 'C:/x' } } },
}));
mk(path.join(ws, 'AGENTS.md'), '# kural');

// ── 1. kaynak tespiti ───────────────────────────────────────────────────────

{
  const { sources } = M.detectSources({ home, workspace: ws });
  const byId = (id) => sources.find((s) => s.id === id);
  check('tespit: JSONL oturumları bulunur', !!byId('chats:jsonl'), sources.map((s) => s.id).join(','));
  check('tespit: JSONL oturumları okunabilir + tanınan biçim',
    !!byId('chats:jsonl') && byId('chats:jsonl').readable === true && byId('chats:jsonl').formatKnown === true);
  check('tespit: harici MCP yapılandırması bulunur', !!byId('mcp:external'));
  check('tespit: çalışma alanı kuralı bulunur', !!byId('rules:rules:AGENTS.md'));
  check('tespit: kural dosyası "zaten okunuyor" der',
    /zaten okuyor/.test((byId('rules:rules:AGENTS.md') || {}).note || ''));
  check('tespit: hiçbir kaynak varsayılan SEÇİLİ değil',
    sources.every((s) => s.selected === undefined));

  const empty = M.detectSources({ home: path.join(tmp, 'bos-home'), workspace: path.join(tmp, 'bos-ws') });
  check('tespit: boş ortamda kaynak yok', empty.sources.length === 0, empty.sources.length);
}

// ── 2. JSONL ayrıştırma ─────────────────────────────────────────────────────

{
  const r = M.parseSessionJsonl(fs.readFileSync(s1, 'utf8'));
  check('ayrıştırma: iki mesaj okunur', r.messages.length === 2, r.messages.length);
  check('ayrıştırma: roller korunur', r.messages[0].role === 'user' && r.messages[1].role === 'assistant');
  check('ayrıştırma: parça dizisi metne çevrilir', /İnceledim\./.test(r.messages[1].content), r.messages[1].content);
  check('ayrıştırma: araç izi görünür', /\[araç: Read\]/.test(r.messages[1].content));
  check('ayrıştırma: kullanıcı turu işaretlenir', r.sawUser === true);

  const bad = M.parseSessionJsonl(fs.readFileSync(s2, 'utf8'));
  check('ayrıştırma: bozuk satır sayılır, koşu ölmez', bad.skippedLines === 2 && bad.messages.length === 1,
    JSON.stringify({ atlanan: bad.skippedLines, mesaj: bad.messages.length }));
  const allBad = M.parseSessionJsonl(fs.readFileSync(s3, 'utf8'));
  check('ayrıştırma: tamamen tanınmayan dosya boş döner', allBad.messages.length === 0, allBad.messages.length);
}

// ── 3. oturum → sohbet ──────────────────────────────────────────────────────

{
  const r = M.chatFromSession({ file: s1, provider: 'jsonl', now: 12345 });
  check('oturum: sohbet üretilir', r.ok === true && !!r.chat);
  check('oturum: başlık ilk kullanıcı mesajından', /Merhaba/.test(r.chat.title), r.chat.title);
  check('oturum: imported izi taşır',
    r.chat.imported && r.chat.imported.provider === 'jsonl' && r.chat.imported.at === 12345);
  check('oturum: kimlik deterministik (imp_…)', /^imp_[0-9a-f]{16}$/.test(r.chat.id), r.chat.id);
  const missing = M.chatFromSession({ file: path.join(tmp, 'yok.jsonl') });
  check('oturum: olmayan dosya hata döner', missing.ok === false && /bulunamadı/.test(missing.error), missing.error);
}

// ── 4. çift import engeli ───────────────────────────────────────────────────

{
  const files = M.listSessions(sessionsDir).map((x) => x.file);
  check('liste: oturum dosyaları bulunur', files.length === 3, files.length);

  const first = M.planImport({ files, provider: 'jsonl', existingKeys: [] });
  check('plan: iki geçerli oturum planlanır', first.plan.length === 2, first.plan.length);
  check('plan: tanınmayan dosya hata listesinde', first.errors.length === 1, first.errors.length);
  check('plan: hata mesajı sessiz değil', /tanınan mesaj yok/.test(first.errors[0].error), first.errors[0].error);

  const keys = M.importedKeys(first.plan.map((p) => p.chat));
  check('anahtar: imported sohbetlerden toplanır', keys.length === 2, keys.join(','));
  const second = M.planImport({ files, provider: 'jsonl', existingKeys: keys });
  check('plan: ikinci kez ÇİFT KAYIT engellenir', second.plan.length === 0 && second.skipped.length === 2,
    JSON.stringify({ plan: second.plan.length, atlanan: second.skipped.length }));

  const other = M.planImport({ files, provider: 'external', existingKeys: keys });
  check('anahtar: sağlayıcı kimliğin parçası', other.plan.length === 2, other.plan.length);
}

// ── 5. MCP sunucuları ───────────────────────────────────────────────────────

{
  const r = M.mcpServersFrom(mcpFile);
  check('mcp: sunucu çıkarılır', r.servers.length === 1 && r.servers[0].name === 'fs', JSON.stringify(r.servers));
  check('mcp: komut ve argümanlar taşınır',
    r.servers[0].command === 'npx' && r.servers[0].args.join(' ') === '-y @mcp/fs', JSON.stringify(r.servers[0]));
  check('mcp: env taşınır', r.servers[0].env.KOK === 'C:/x');
  const broken = M.mcpServersFrom(path.join(ws, 'AGENTS.md'));
  check('mcp: bozuk JSON hata döner (çökmez)', !!broken.error && broken.servers.length === 0, broken.error);
}

// ── 6. göç günlüğü + geri alma ──────────────────────────────────────────────

{
  const a = M.recordImport(ws, [{ key: 'jsonl::a', kind: 'chat', provider: 'jsonl', status: 'ok', at: 1 }]);
  check('günlük: yazılır', a.ok === true && a.entries.length === 1, a.error || '');
  const b = M.recordImport(ws, [{ key: 'jsonl::a', kind: 'chat', provider: 'jsonl', status: 'error', detail: 'yeniden deneme', at: 2 }]);
  check('günlük: aynı anahtar İKİNCİ kez eklenmez', b.entries.length === 1, b.entries.length);
  check('günlük: sonuç GÜNCELLENİR', b.entries[0].status === 'error' && b.entries[0].detail === 'yeniden deneme');
  const read = M.readImportLog(ws);
  check('günlük: diskten okunur', read.entries.length === 1 && read.entries[0].key === 'jsonl::a');
  check('günlük: dosya atomik yazılır (tmp kalmaz)',
    fs.existsSync(path.join(ws, '.remona', 'import-log.json')) && !fs.existsSync(path.join(ws, '.remona', 'import-log.json.tmp')));

  const chats = [
    { id: 'kendi-1', title: 'benim sohbetim' },
    { id: 'imp_x', imported: { provider: 'jsonl', sourcePath: s1 } },
    { id: 'imp_y', imported: { provider: 'jsonl', sourcePath: s2 } },
  ];
  const undo = M.undoCandidates(chats);
  check('geri alma: yalnız içe alınanlar', undo.length === 2 && !undo.includes('kendi-1'), undo.join(','));
  check('geri alma: kullanıcı sohbeti KORUNUR', M.undoCandidates([{ id: 'benim' }]).length === 0);
}

// ── rapor ───────────────────────────────────────────────────────────────────

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* yoksay */ }

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? '  ok  ' : ' FAIL '} ${r.name}${r.detail ? '  — ' + r.detail : ''}`);
console.log(failed.length ? `\nFAIL (${failed.length}/${results.length})` : `\nPASS (${results.length}/${results.length})`);
process.exit(failed.length ? 1 : 0);
