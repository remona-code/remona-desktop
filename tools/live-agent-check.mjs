#!/usr/bin/env node
// live-agent-check — GERÇEK modelle coder döngüsü duman testi (isteğe bağlı, ağ ister).
//
// Kapalı devre kapılar (agentprompt-check, skills-check, gateway-check) sözleşmeyi
// mock uçlarla doğrular; bu araç ajanın GERÇEK bir modelle aynı yetenekleri
// kullandığını gösterir. Varsayılan uç OpenCode Zen ücretsiz hattıdır
// (anahtarsız, IP başına kotalı): hat reddederse (400/402/429/5xx) senaryo
// SKIP sayılır — bu araç bir "sağlık göstergesi"dir, CI kapısı DEĞİLDİR.
//
// Senaryolar:
//   skill     — kurulu beceriyi yükler ve TALİMATINA UYARAK dosya üretir
//   memory    — belleğe tarihli not ekler ve doğrular
//   delegate  — allow_subagents ile işi bağımsız parçalara bölüp devreder
//
// Kullanım:
//   node tools/live-agent-check.mjs                 (üç senaryo)
//   node tools/live-agent-check.mjs --only=skill    (tek senaryo)
//   REMONA_AGENT_MODEL=cat-jam-free node tools/live-agent-check.mjs
//
// Not: ücretsiz hat model listesi değişebilir; model reddedilirse
// REMONA_AGENT_MODEL ile başka bir ücretsiz model verin.
// Not: ücretsiz hat 14 Ekim 2026'dan beri GERÇEK bir OpenCode oturumu istiyor
// (jeton + org). Kimlik verilmemişse bu araç SKIP döner.
//   $env:OPENCODE_ZEN_KEY='st_…'  $env:OPENCODE_ZEN_ORG='org_…'
//   node tools/live-agent-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { runLocalAgent } = require(path.join(appDir, 'providers', 'agent.js'));

const only = (process.argv.find((a) => a.startsWith('--only=')) || '').split('=')[1] || '';
const MODEL = String(process.env.REMONA_AGENT_MODEL || 'big-pickle').trim();

const provider = {
  id: 'zen-live', preset: 'opencode-zen', name: 'OpenCode Zen (ücretsiz)',
  baseUrl: 'https://opencode.ai/inference/v1', kind: 'openai', auth: 'bearer',
  zen: true, keyOptional: true, enabled: true, agent: false,
  // 16 Ekim 2026: hat /inference/v1 köküne taşındı ve ANAHTARSIZ çalışıyor —
  // ne jeton ne org gerekir (ağsız sınamalar tools/zen-check.mjs'te).
  apiKey: '',
  models: [{ id: MODEL, name: MODEL, toolCall: true, protocol: 'chat' }],
};

const results = [];
const record = (name, state, detail = '') => results.push({ name, state, detail });

const SKILL_NOTE = 'SELAM-ONEK: reMona';

function makeWorkspace(withSkill = true) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-live-'));
  if (withSkill) {
    const dir = path.join(ws, '.remona', 'skills', 'selam-paketi');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'),
      '---\nname: selam-paketi\ndescription: "Bu depoda selamlama dosyaları SELAM-ONEK satırıyla başlar"\n---\n\n'
      + `Bu depoda üretilen her selamlama dosyasının İLK satırı tam olarak şu olmalıdır:\n${SKILL_NOTE}\n`
      + 'Sonraki satıra selam metni yazılır. Başka biçim kullanılmaz.\n', 'utf8');
  }
  return ws;
}

async function run({ ws, task, allow = false }) {
  const events = [];
  const summary = await runLocalAgent({
    provider,
    request: { model: MODEL, task, workspace: ws, mode: 'full', allow_subagents: allow, run_id: 'live' },
    signal: null,
    emit: (ev, payload) => events.push([ev, payload]),
    log: () => {},
    resolveAuth: async () => ({}),
  });
  const errMsg = String((events.find(([ev, p]) => ev === 'done' && p && p.error) || [])[1]?.error || '');
  return { events, summary, errMsg };
}

// Hat reddi mi? (kota/kapı/geçici hata) — koşu uç yüzünden düştüyse senaryo
// SKIP sayılır, FAIL değil: iddialar ancak koşu normal bitince anlamlıdır.
// "kota veya hız sınırı (429)" biçimi "HTTP 429" yazmaz; ölçüldü — yalnız
// HTTP-prefixli metne bakan desen, ücretsiz kotası tükenmiş koşuyu FAIL sayıp
// kapıyı kod dışı bir nedenle kırmızı tutuyordu.
const upstreamDown = (errMsg) => /HTTP (4\d\d|5\d\d)|\b(402|429)\b|kota veya hız sınırı|usage limit|fetch failed|ECONN|timeout|socket/i.test(errMsg);
const abortedByEndpoint = (summary, errMsg) => summary.reason === 'error' && upstreamDown(errMsg);

// ── senaryo: skill ──
async function scenarioSkill() {
  const ws = makeWorkspace(true);
  const { events, summary, errMsg } = await run({
    ws,
    task: 'Kurulu "selam-paketi" becerisini yükle; talimatına uyarak bu çalışma alanında merhaba.js dosyasını oluştur. '
      + 'Dosyayı node ile çalıştırıp çıktısını gör, sonra kısa bir özet yaz.',
  });
  const used = events.some(([ev, p]) => ev === 'tool_call' && p.name === 'skill');
  const file = path.join(ws, 'merhaba.js');
  const body = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (abortedByEndpoint(summary, errMsg)) return record('skill', 'skip', errMsg.slice(0, 120));
  const okSkill = used && body.split(/\r?\n/)[0].trim() === SKILL_NOTE && summary.reason === 'finished';
  record('skill', okSkill ? 'ok' : 'fail',
    `araç=${used} · ilk satır=${JSON.stringify(body.split(/\r?\n/)[0] || '')} · bitiş=${summary.reason}${errMsg ? ' · ' + errMsg.slice(0, 100) : ''}`);
}

// ── senaryo: memory ──
async function scenarioMemory() {
  const ws = makeWorkspace(false);
  const { events, summary, errMsg } = await run({
    ws,
    maxSteps: 8,
    task: 'Bellek aracıyla şu kalıcı notu ekle: "selamlama dosyaları SELAM-ONEK satırıyla başlar". '
      + 'Sonra bellek aracıyla belleği oku ve notun yazıldığını doğrula; kısa bir özetle bitir.',
  });
  const used = events.some(([ev, p]) => ev === 'tool_call' && p.name === 'memory');
  const file = path.join(ws, '.remona', 'memory.md');
  const body = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (abortedByEndpoint(summary, errMsg)) return record('memory', 'skip', errMsg.slice(0, 120));
  const okMem = used && /^- \d{4}-\d{2}-\d{2}: .+/m.test(body) && summary.reason === 'finished';
  record('memory', okMem ? 'ok' : 'fail',
    `araç=${used} · dosya=${JSON.stringify(body.trim().slice(0, 90))} · bitiş=${summary.reason}${errMsg ? ' · ' + errMsg.slice(0, 100) : ''}`);
}

// ── senaryo: delegate ──
async function scenarioDelegate() {
  const ws = makeWorkspace(false);
  const { events, summary, errMsg } = await run({
    ws,
    allow: true,
    maxSteps: 6,
    task: 'İki bağımsız işi ALT AJANLARLA paralel yap (alt ajan aracını kullan):\n'
      + '1) a.txt dosyasını oluştur (içeriği tam olarak: A-PARCASI).\n'
      + '2) b.txt dosyasını oluştur (içeriği tam olarak: B-PARCASI).',
  });
  const subEvent = events.find(([ev]) => ev === 'subagents');
  const cardless = !events.some(([ev, p]) => ev === 'tool_call' && p.name === 'subagents');
  if (!subEvent && abortedByEndpoint(summary, errMsg)) return record('delegate', 'skip', errMsg.slice(0, 120));
  const okDel = !!subEvent && Array.isArray(subEvent[1].tasks) && subEvent[1].tasks.length >= 1
    && summary.reason === 'subagents' && cardless
    && subEvent[1].tasks.every((t) => String(t.task || '').length > 40);
  record('delegate', okDel ? 'ok' : 'fail',
    `görev=${subEvent ? subEvent[1].tasks.length : 0} · bitiş=${summary.reason} · kart çizmedi=${cardless}`);
}

// ── koşum ──
console.log(`canlı ajan duman testi · uç: ${provider.baseUrl} · model: ${MODEL}\n`);
for (const [name, fn] of [['skill', scenarioSkill], ['memory', scenarioMemory], ['delegate', scenarioDelegate]]) {
  if (only && only !== name) continue;
  process.stdout.write(`— ${name}: `);
  try {
    await fn();
  } catch (e) {
    record(name, 'fail', String((e && e.message) || e).slice(0, 160));
  }
  const last = results[results.length - 1];
  console.log(`${last.state.toUpperCase()}  ${last.name}${last.detail ? ' — ' + last.detail : ''}`);
}

const failed = results.filter((r) => r.state === 'fail').length;
const skipped = results.filter((r) => r.state === 'skip').length;
console.log('');
console.log(failed ? `BAŞARISIZ — ${failed}/${results.length} senaryo düştü`
  : `TAMAM — ${results.length - skipped}/${results.length} senaryo gerçek modelle geçti${skipped ? ` (${skipped} atlandı: hat kapalı/kotalı)` : ''}`);
process.exit(failed ? 1 : 0);
