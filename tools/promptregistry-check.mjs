#!/usr/bin/env node
// promptregistry-check — C3 "prompt bölüm kaydı" kapısı.
//
// NEDEN: sistem istemi tek fonksiyonda uçtan uca kuruluyordu; bölüm eklemek
// isteyen eklenti ya çekirdeği değiştiriyor ya da metni dışarıdan yamıyordu.
// Kayıt defteri bunu ADLI + SIRALI kayda çevirir: aynı ad+konum çakışması AÇIK
// hatadır, kapsam gölgelemesi çekirdek bölümü silmeden değiştirir.
//
// Bu kapı sözleşmeyi GERÇEK modüllerle ölçer:
//   1) kayıt defteri birim sözleşmesi (sıra, çakışma, gölgeleme, complete,
//      üretici metin, hatalı girdi, unregister, scopes),
//   2) entegrasyon: `buildSystemPrompt` BAYT-PARİTE kanıtı — bölümlerin
//      birleşimi üretim çıktısına eşit; statik bölümler (K3) dinamiklerden önce;
//      işaret sırası (persona → kabuk → araç sözleşmesi → AGENTS → Skills → …),
//   3) tel: agent.js kayıt defterini kullanır, package.json'da kapı kayıtlıdır.
//
// DUYARLILIK (plan §8.2): çakışma kontrolü YUTAN bozuk kopya üzerinde aynı
// birim paketi koşar; çakışma/gölgeleme iddiaları DÜŞMELİDİR.
// Çıktı: "temiz N/N · bozulmuş M/N".
//
// Kullanım: node tools/promptregistry-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const REGISTRY_SRC = path.join(appDir, 'providers', 'system-prompt-registry.js');
const AGENT_SRC = path.join(appDir, 'providers', 'agent.js');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-pr-'));

const registryModule = require(REGISTRY_SRC);
const agent = require(AGENT_SRC);

// ─────────────────────────────── yardımcı ───────────────────────────────────
function makeCollector() {
  const list = [];
  const ok = (name) => { list.push({ name, pass: true }); return true; };
  const bad = (name, extra = '') => { list.push({ name, pass: false, extra }); return false; };
  const check = (name, cond, extra = '') => (cond ? ok(name) : bad(name, extra));
  return { list, ok, bad, check };
}

function throwsCode(fn, code) {
  try { fn(); return false; } catch (e) { return !!e && e.code === code; }
}

// ───────────────────── 1) kayıt defteri birim sözleşmesi ────────────────────

function registrySuite(reg) {
  const { list, check } = makeCollector();
  const { createRegistry, ORDER } = reg;

  // sıra + eşitlik bozucu (deterministik)
  {
    const r = createRegistry();
    r.register({ name: 'z-son', order: 200, text: 'C' });
    r.register({ name: 'a-once', order: 100, text: 'A' });
    r.register({ name: 'b-orta', order: 100, text: 'B' });
    check('sıra: order\'a göre artan', r.render({}) === 'ABC');
    check('sıra: eşit order\'da ad sözlük sırası (deterministik)',
      r.render({}) === 'ABC' && r.sections()[0].name === 'a-once');
  }

  // aynı kapsamda aynı ad → AÇIK çakışma hatası
  {
    const r = createRegistry();
    r.register({ name: 'bölüm', order: 10, text: 'x' });
    check('çakışma: aynı kapsamda aynı ad REDDEDİLİR (açık hata)',
      throwsCode(() => r.register({ name: 'bölüm', order: 20, text: 'y' }), 'PROMPT_SECTION_DUPLICATE'));
    check('çakışma: reddedilen kayıt mevcut bölümü DEĞİŞTİRMEZ', r.render({}) === 'x');
  }

  // kapsam gölgeleme: kök silinmez, kapsam kendi metnini basar
  {
    const r = createRegistry();
    r.register({ name: 'tool-contract', order: 300, text: 'KÖK' });
    r.register({ name: 'tool-contract', order: 300, text: 'KAPSAM' }, 'eklenti');
    check('gölgeleme: kapsam aynı adı yeniden kaydedebilir',
      r.render({}, { scope: 'eklenti' }) === 'KAPSAM');
    check('gölgeleme: kök görünüm DEĞİŞMEZ (silinmez)', r.render({}) === 'KÖK');
    check('gölgeleme: kök kayıt başka kapsamı etkilemez',
      r.render({}, { scope: 'baska' }) === 'KÖK' && r.has('tool-contract'));
  }

  // complete / boş bölüm
  {
    const r = createRegistry();
    r.register({ name: 'bos', order: 10, text: '' });
    r.register({ name: 'zorunlu', order: 20, text: '', complete: true });
    check('boş bölüm atlanır, complete bölüm basılır', r.render({}) === '');
    r.register({ name: 'dolu', order: 30, text: 'X' });
    check('boş bölüm metne karışmaz (separator yok)', r.render({}) === 'X');
  }

  // üretici metin + ctx
  {
    const r = createRegistry();
    r.register({ name: 'uret', order: 10, text: (ctx) => 'değer:' + String(ctx.mode) });
    check('metin üreticisi ctx alır', r.render({ mode: 'plan' }) === 'değer:plan');
    r.register({ name: 'patlar', order: 20, text: () => { throw new Error('boom'); } });
    check('üretici hata verirse AÇIK hata (sessiz boşluk yok)',
      throwsCode(() => r.render({}), 'PROMPT_SECTION_TEXT_FAILED'));
  }

  // hatalı girdi
  {
    const r = createRegistry();
    check('girdi: adsız bölüm REDDEDİLİR',
      throwsCode(() => r.register({ order: 1, text: 'x' }), 'PROMPT_SECTION_INVALID'));
    check('girdi: order sayı değilse REDDEDİLİR',
      throwsCode(() => r.register({ name: 'a', order: 'x', text: 'x' }), 'PROMPT_SECTION_INVALID'));
    check('girdi: text dize/fonksiyon değilse REDDEDİLİR',
      throwsCode(() => r.register({ name: 'a', order: 1, text: 42 }), 'PROMPT_SECTION_INVALID'));
    check('girdi: nesne olmayan bölüm REDDEDİLİR',
      throwsCode(() => r.register(null), 'PROMPT_SECTION_INVALID'));
  }

  // unregister / scopes / has / size
  {
    const r = createRegistry();
    r.register({ name: 'a', order: 1, text: 'A' });
    r.register({ name: 'a', order: 1, text: 'A2' }, 'kapsam');
    check('unregister yalnız kendi kapsamından siler',
      r.unregister('a', 'kapsam') === true && r.render({}) === 'A' && r.render({}, { scope: 'kapsam' }) === 'A');
    check('scopes: kayıtlı kapsamlar listelenir', r.scopes().includes('root') && r.scopes().includes('kapsam'));
    check('size/has tutarlı', r.size() === 1 && r.has('a') === true && r.has('yok') === false);
    check('ORDER sabitleri bantlı (statik < dinamik)',
      ORDER.PERSONA < ORDER.SHELL && ORDER.SHELL < ORDER.TOOL_CONTRACT &&
      ORDER.TOOL_CONTRACT < ORDER.AGENTS && ORDER.AGENTS < ORDER.SKILLS &&
      ORDER.SKILLS < ORDER.MEMORY && ORDER.MEMORY < ORDER.MCP &&
      ORDER.MCP < ORDER.PLUGIN && ORDER.PLUGIN < ORDER.PERSONA_TAIL);
  }

  return list;
}

// ───────────── 2) entegrasyon: buildSystemPrompt bayt-parite + K3 sırası ────

function integrationSuite() {
  const { list, check } = makeCollector();
  const wsRoot = path.join(TMP, 'ws');
  const ws = path.join(wsRoot, 'proje');
  fs.mkdirSync(path.join(ws, '.remona'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'AGENTS.md'), '# Talimat\n\nAGENTS satırı.\n', 'utf8');
  fs.writeFileSync(path.join(ws, '.remona', 'memory.md'), '- not\n', 'utf8');

  let cap = null;
  let prompt = '';
  try {
    prompt = agent.buildSystemPrompt(ws, 'full', {});
    cap = agent.buildSystemPrompt(ws, 'full', { __captureSections: true });
  } catch (e) {
    check('entegrasyon: buildSystemPrompt koşar', false, String((e && e.message) || e));
    return list;
  }
  check('entegrasyon: üretim yolu DİZE döner (tip değişmedi)', typeof prompt === 'string');
  check('entegrasyon: denetim kancası {prompt, sections} döner',
    !!cap && typeof cap.prompt === 'string' && Array.isArray(cap.sections));
  check('entegrasyon: bölümlerin birleşimi = üretim çıktısı (BAYT-PARİTE)',
    cap && cap.prompt === prompt && cap.sections.map((s) => s.text).join('') === prompt);
  check('entegrasyon: üretim çıktısı boş değil', prompt.length > 1000);

  const names = cap ? cap.sections.map((s) => s.name) : [];
  // persona-tail KOŞULLUDUR (persona.tail varsa eklenir); burada yalnız
  // koşulsuz çekirdek bölümler beklenir. Kaynağın 'persona-tail' kaydı tel
  // kontrolünde doğrulanır.
  const expected = ['persona-body', 'shell-contract', 'tool-contract', 'agents-md', 'project-memory'];
  check('entegrasyon: çekirdek bölümler ADIYLA kayıtlı',
    expected.every((n) => names.includes(n)), names.join(','));
  const orders = cap ? cap.sections.map((s) => s.order) : [];
  check('entegrasyon: bölüm sırası artan (order)',
    orders.every((o, i) => i === 0 || orders[i - 1] <= o));
  check('K3: statik bölümler (≤300) dinamiklerden (≥1000) ÖNCE',
    cap && Math.max(...cap.sections.filter((s) => s.order <= 300).map((s) => s.order)) <
      Math.min(...cap.sections.filter((s) => s.order >= 1000).map((s) => s.order)));

  const marks = ['# Shell contract (this machine)', '# Local tool contract (reMona IDE)', '# AGENTS.md (project instructions)', '# Project memory (.remona/memory.md)'];
  const positions = marks.map((m) => prompt.indexOf(m));
  check('entegrasyon: istem işaretleri var ve SIRALI',
    positions.every((p) => p >= 0) && positions.every((p, i) => i === 0 || positions[i - 1] < p));

  // eklenti bölümü: kuyruğa eklenir
  try {
    const withExt = agent.buildSystemPrompt(ws, 'full', {
      __captureSections: true,
      promptSections: [{ name: 'deney-bolumu', order: 4000, text: '\n\n# Deney\n\nMetin.' }],
    });
    const ext = withExt.sections.find((s) => s.name === 'deney-bolumu');
    check('eklenti: meta.promptSections bölümü kuyruğa eklenir',
      !!ext && ext.order === 4000 && withExt.prompt.endsWith('\n\n# Deney\n\nMetin.'));
  } catch (e) {
    check('eklenti: meta.promptSections bölümü kuyruğa eklenir', false, String((e && e.message) || e));
  }

  // çekirdek adla çakışan eklenti bölümü → AÇIK hata (sessiz gölgeleme yok)
  check('eklenti: çekirdek adla çakışma AÇIK hata verir',
    throwsCode(() => agent.buildSystemPrompt(ws, 'full', {
      promptSections: [{ name: 'tool-contract', order: 999, text: 'x' }],
    }), 'PROMPT_SECTION_DUPLICATE'));

  return list;
}

// ────────────────────── 3) kaynak bağlantıları (wiring) ─────────────────────

function wiringSuite() {
  const { list, check } = makeCollector();
  const agentSrc = fs.readFileSync(AGENT_SRC, 'utf8');
  const regSrc = fs.readFileSync(REGISTRY_SRC, 'utf8');
  check('tel: agent.js kayıt defterini yükler',
    /require\('\.\/system-prompt-registry'\)/.test(agentSrc) && /promptRegistry\.createRegistry\(/.test(agentSrc));
  check('tel: agent.js bölümleri ADIYLA kaydeder (monolitik montaj kalktı)',
    /name: 'persona-body'/.test(agentSrc) && /name: 'shell-contract'/.test(agentSrc) &&
    /name: 'tool-contract'/.test(agentSrc) && /name: 'persona-tail'/.test(agentSrc) &&
    !/const head = base\s*\n\s*\? `\$\{base\}\$\{shellBlock\}/.test(agentSrc));
  check('tel: kayıt defteri SAF (electron/ağ yok)',
    !/require\('electron'\)/.test(regSrc) && !/\bfetch\s*\(/.test(regSrc));
  let pkg = {};
  try { pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')); } catch { /* yoksay */ }
  check('tel: package.json check:promptregistry kaydı',
    !!(pkg.scripts && pkg.scripts['check:promptregistry'] === 'node tools/promptregistry-check.mjs'));
  return list;
}

// ───────────────────────── duyarlılık enjeksiyonu ──────────────────────────

// Bozuk kopya: çakışma kontrolü YUTULUR (ikinci kayıt sessizce kazanır).
const MUTATION_SENTINEL = "      throw fail('PROMPT_SECTION_DUPLICATE',";
const MUTATION_REPLACEMENT = "      return existing; // MUTANT: çakışma sessizce yutuldu\n      throw fail('PROMPT_SECTION_DUPLICATE',";

function buildMutant() {
  let src = fs.readFileSync(REGISTRY_SRC, 'utf8');
  const applied = src.includes(MUTATION_SENTINEL);
  if (applied) src = src.replace(MUTATION_SENTINEL, MUTATION_REPLACEMENT);
  const file = path.join(TMP, 'system-prompt-registry-mutated.js');
  fs.writeFileSync(file, src, 'utf8');
  return { file, applied };
}

// ─────────────────────────────── rapor ─────────────────────────────────────

const GREEN = 'PASS';
const RED = 'FAIL';
const pad = (s) => (s === GREEN ? GREEN + '  ' : RED + '  ');

function printResults(list) {
  for (const r of list) {
    console.log(pad(r.pass ? GREEN : RED) + r.name + (r.extra ? '  — ' + r.extra : ''));
  }
}

async function main() {
  const clean = [
    ...registrySuite(registryModule),
    ...integrationSuite(),
    ...wiringSuite(),
  ];
  printResults(clean);
  const cleanPass = clean.filter((r) => r.pass).length;
  const cleanTotal = clean.length;
  if (cleanPass !== cleanTotal) {
    console.log('\n' + RED + ' — kayıt defteri sözleşmesi kırık: ' + (cleanTotal - cleanPass) + ' kontrol düştü');
    return 1;
  }

  // duyarlılık: çakışmayı yutan kopya
  const { file, applied } = buildMutant();
  delete require.cache[require.resolve(file)];
  const mutated = require(file);
  const mut = registrySuite(mutated);
  const mutPass = mut.filter((r) => r.pass).length;
  const mutTotal = mut.length;
  const mutFailures = mut.filter((r) => !r.pass);
  const conflictDropped = mutFailures.some((r) => /çakışma/.test(r.name));

  console.log('\n' + '-'.repeat(72));
  console.log('DUYARLILIK — enjeksiyon: çakışma kontrolü yutuluyor (uyumlu: ' + applied + '); bozuk kopya ' +
    path.basename(file));
  if (mutFailures.length) {
    console.log('bozuk kopyada düşen kontroller:');
    for (const r of mutFailures.slice(0, 10)) console.log('  - ' + r.name);
  }
  console.log('\n— temiz ' + cleanPass + '/' + cleanTotal + ' · bozulmuş ' + mutPass + '/' + mutTotal +
    ' (' + mutFailures.length + ' kontrol düştü)');

  if (!applied) {
    console.log('\n' + RED + ' — duyarlılık enjeksiyonu uygulanamadı (hedef satır kaybolmuş)');
    return 2;
  }
  if (!conflictDropped) {
    console.log('\n' + RED + ' — bozuk kopya çakışma iddialarını DÜŞÜRMEDİ: kapı çakışmayı ölçmüyor');
    return 1;
  }
  if (mutPass >= cleanPass) {
    console.log('\n' + RED + ' — bozulmuş kopya temiz kopya kadar geçti: duyarlılık yok');
    return 1;
  }
  console.log('\nTÜMÜ GEÇTİ — ' + cleanPass + '/' + cleanTotal + ' geçti · duyarlılık: temiz ' +
    cleanPass + '/' + cleanTotal + ' · bozulmuş ' + mutPass + '/' + mutTotal + ' (duyarlılık kanıtlı)');
  return 0;
}

main()
  .then((code) => {
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* kilitli kalmış olabilir */ }
    process.exit(code);
  })
  .catch((err) => {
    console.log(RED + '  CHECK HATASI: ' + String((err && err.stack) || err));
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* yoksay */ }
    process.exit(2);
  });
