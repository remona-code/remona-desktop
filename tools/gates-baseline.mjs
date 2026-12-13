#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// Kapı temel kaydı (P0-01 / §8.2).
//
// package.json'daki tüm `check:*` betiklerini SIRAYLA koşar (jobs daima 1;
// kapılar aynı geçici dizinleri ve portları kullanabildiği için paralel koşum
// yapılmaz). Her kapı için süre, çıkış kodu, sinyal ve çıktı kuyruğu kaydedilir;
// sonuç JSON + Markdown olarak artifacts/ altına yazılır.
//
// Electron/CDP gerektiren kapılar, hedef dosyanın KODUNDA kanıt aranarak
// sınıflandırılır (class=electron) ve varsayılan olarak koşulmaz. Kaynak
// metnindeki yorumlar sınıflandırmadan ÖNCE sıyrılır: yorumdaki bir kelime
// (ör. MANUAL listesindeki "9222") kanıt sayılmaz. Kanıt yalnız kod düzeyinde
// aranır: require/from 'electron', spawn|execFile(electronPath, remote-debugging-port,
// connectOverCDP, tools/cdp.mjs importu, electronPath ataması. "9222" tek başına
// yetmez; yalnız bu kanıtlardan biriyle birlikte destekleyici token olarak
// kaydedilir. Sınıflandırma yine de sezgiseldir; yanlış pozitif/negatif riski
// kabul edilir ve gerekçe matchToken alanında saklanır.
// `--include-electron` ile electron kapıları da denenir (CDP yoksa çoğu düşer;
// bu da bilinçli bir ölçümdür).
//
// Kullanım:
//   node tools/gates-baseline.mjs
//   node tools/gates-baseline.mjs --only=check:logger,check:wiring --timeout=60000
//   node tools/gates-baseline.mjs --out=artifacts/x.json --quiet
//   node tools/gates-baseline.mjs --include-electron
//
// Çıkış kodu: ölçüm tamamlandıysa 0 (kapıların kırmızı olması aracı düşürmez).
// ─────────────────────────────────────────────────────────────────────────────

'use strict';

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const JOBS = 1; // Tasarım gereği sabit: kapılar sırayla koşar.

// Kod düzeyi kanıt desenleri. Her biri kendi etiketiyle kaydedilir; matchToken
// bu etiketlerden oluşur. Desenler yorumlar sıyrıldıktan sonra aranır.
const CODE_EVIDENCE = [
  { token: "require('electron')", re: /require\s*\(\s*['"`]electron['"`]\s*\)/ },
  { token: "from 'electron'", re: /(?:from|import\s*\()\s*['"`]electron(?:\/[^'"`]*)?['"`]/ },
  { token: 'spawn(electronPath)', re: /(?:spawn|execFile)\s*\(\s*electronPath\b/ },
  { token: 'remote-debugging-port', re: /remote-debugging-port/ },
  { token: 'connectOverCDP', re: /connectOverCDP/ },
  { token: 'tools/cdp.mjs importu', re: /['"`][^'"`]*cdp\.mjs['"`]/ },
  { token: 'electronPath =', re: /electronPath\s*=(?!=)/ },
];

// Destekleyici token'lar tek başına sınıf belirlemez; yalnız bir kod kanıtı
// varsa matchToken'a eklenir ("9222" dahil).
const SUPPORT_TOKENS = ['9222', '_electron', 'BrowserWindow', 'webContents'];

const STREAM_CAP = 64 * 1024; // Kapı başına tutulan çıktı kuyruğu (karakter).
const TAIL_LINES = 20;

// ── CLI ──────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const opts = {
    out: null,
    timeout: 180_000,
    includeElectron: false,
    only: null,
    quiet: false,
    render: null,
    help: false,
  };
  for (const arg of argv) {
    if (arg === '--include-electron') opts.includeElectron = true;
    else if (arg === '--quiet' || arg === '-q') opts.quiet = true;
    else if (arg === '--no-retry') opts.noRetry = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg.startsWith('--out=')) opts.out = arg.slice('--out='.length);
    else if (arg.startsWith('--render=')) opts.render = arg.slice('--render='.length);
    else if (arg.startsWith('--timeout=')) {
      const n = Number(arg.slice('--timeout='.length));
      if (!Number.isFinite(n) || n <= 0) throw new Error(`geçersiz --timeout: ${arg}`);
      opts.timeout = Math.round(n);
    } else if (arg.startsWith('--only=')) {
      const raw = arg.slice('--only='.length).split(',').map((s) => s.trim()).filter(Boolean);
      if (!raw.length) throw new Error('--only boş olamaz');
      opts.only = raw.map((n) => (n.startsWith('check:') ? n : `check:${n}`));
    } else {
      throw new Error(`bilinmeyen argüman: ${arg}`);
    }
  }
  return opts;
}

function usage() {
  return [
    'Kullanım: node tools/gates-baseline.mjs [seçenekler]',
    '',
    '  --out=<yol>        JSON çıktı yolu (varsayılan: artifacts/gates-baseline-<tarih>.json)',
    '  --timeout=<ms>     Kapı başına zaman aşımı (varsayılan: 180000)',
    '  --include-electron Electron sınıflı kapıları da dene (CDP yoksa çoğu düşer)',
    '  --only=check:a,b   Yalnız verilen kapıları koş',
    '  --render=<json>    Koşmadan, var olan JSON\'dan .md özetini yeniden üret',
    '  --quiet            Kapı başına satır yazma; yalnız özet',
    '  --help             Bu metin',
  ].join('\n');
}

// ── Yardımcılar ──────────────────────────────────────────────────────────────
function localDateStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// package.json komutunu argv'ye çevirir (tırnak destekli, tek komut varsayımı).
function tokenize(command) {
  const out = [];
  let cur = '';
  let quote = null;
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (/\s/.test(ch)) {
      if (cur) {
        out.push(cur);
        cur = '';
      }
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function resolveTarget(name, command) {
  const tokens = tokenize(command);
  const shellMeta = /(&&|\|\||[|<>])/;
  if (shellMeta.test(command)) {
    return { ok: false, reason: 'kabuk operatörü içeriyor (tek komut çözülemedi)' };
  }
  if (!tokens.length || path.basename(tokens[0]).toLowerCase() !== 'node') {
    return { ok: false, reason: `node ile başlamıyor: ${tokens[0] ?? '(boş)'}` };
  }
  if (tokens.length < 2) return { ok: false, reason: 'hedef dosya yok' };
  const raw = tokens[1];
  const abs = path.resolve(ROOT, raw);
  if (!existsSync(abs)) return { ok: false, reason: `dosya bulunamadı: ${raw}` };
  const args = tokens.slice(2);
  return { ok: true, raw, abs, args };
}

// Kaynaktaki yorumları sıyırır; string literallerini OLDUĞU GİBİ korur
// (kanıtlar çoğunlukla string içindedir). Şablon literalindeki ${...} kodu da
// string sayılır — bu bilinçli bir basitleştirmedir; kanıt desenleri dar
// olduğu için pratikte yanlış sınıflandırma üretmez. Regex literal içindeki
// "//" dizisi de nadir bir köşe durumdur.
function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i++;
      while (i < n) {
        const c = src[i];
        if (c === '\\') {
          out += c + (src[i + 1] ?? '');
          i += 2;
          continue;
        }
        out += c;
        i++;
        if (c === quote) break;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < n && src[i] !== '\n') i++; // satır sonu korunur
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function classify(source) {
  const code = stripComments(source);
  const primary = CODE_EVIDENCE.filter((e) => e.re.test(code)).map((e) => e.token);
  if (!primary.length) {
    return { className: 'node', matched: [], matchToken: null };
  }
  const support = SUPPORT_TOKENS.filter((t) => code.includes(t));
  const matched = [...primary, ...support];
  return { className: 'electron', matched, matchToken: matched.join(',') };
}

function tailLines(text, n = TAIL_LINES) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.slice(-n);
}

function clip(s, n = 220) {
  const one = String(s).replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
}

function firstErrorLine(rec) {
  // PASS satırları hata sanılmasın: önce güçlü hata işaretleri, sonra PASS
  // olmayan ilk stderr/stdout satırı, en son çıkış kodu.
  const strong = /(^|\s)(FAIL|BAŞARISIZ|✗|Error|error:|not ok|düştü|patladı)/;
  const isPass = /^\s*PASS\b/;
  const all = [...rec.stdoutTail, ...rec.stderrTail];
  const marked = all.find((l) => strong.test(l));
  if (marked) return clip(marked);
  const nonPass = all.find((l) => l.trim() && !isPass.test(l));
  if (nonPass) return clip(nonPass);
  if (rec.timedOut) return `zaman aşımı (>${rec.timeoutMs} ms)`;
  return `çıkış kodu ${rec.exitCode}`;
}

// Zaman aşımında yalnız doğrudan çocuk değil, süreç ağacı da kapatılır;
// aksi halde kapının açtığı Electron/worker süreçleri portu veya geçici
// dizini tutup sonraki kapıları kirletir. Windows'ta taskkill /T kullanılır.
function killTree(child) {
  try {
    child.kill('SIGKILL');
  } catch {
    /* süreç zaten gitmiş olabilir */
  }
  if (process.platform === 'win32' && child.pid) {
    try {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } catch {
      /* en iyi çaba */
    }
  }
}

// ── Tek kapı koşumu ──────────────────────────────────────────────────────────
function runGate(gate, timeoutMs) {
  return new Promise((resolve) => {
    const startedAt = new Date().toISOString();
    const t0 = process.hrtime.bigint();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let timer = null;
    let hardStop = null;

    // DSH/Electron alt süreç ortamından `ELECTRON_RUN_AS_NODE=1` MİRAS alınabilir.
    // Electron kapıları bu bayrakla koşarsa electron ikilisi Node gibi davranır,
    // uygulama `ipcMain undefined` ile düşer ve TÜM kapılar sahte-kırmızı olur
    // (ölçüldü 2026-12-06). Electron sınıflı kapıda bayrak açıkça silinir.
    const env = { ...process.env, CI: '1' };
    if (gate.className === 'electron') delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(process.execPath, [gate.file, ...gate.args], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const finish = (exitCode, signal, spawnError) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (hardStop) clearTimeout(hardStop);
      const durationMs = Math.round(Number(process.hrtime.bigint() - t0) / 1e6);
      const rec = {
        name: gate.name,
        command: gate.command,
        file: gate.file,
        className: gate.className,
        matchToken: gate.matchToken,
        matchedTokens: gate.matchedTokens,
        args: gate.args,
        exitCode: exitCode === undefined ? null : exitCode,
        signal: signal ?? null,
        timedOut,
        durationMs,
        startedAt,
        status: 'fail',
        stdoutTail: tailLines(stdout),
        stderrTail: tailLines(stderr),
        timeoutMs,
      };
      if (spawnError) {
        rec.note = `başlatılamadı: ${spawnError.message}`;
        rec.exitCode = null;
        rec.signal = null;
      }
      rec.status = timedOut ? 'timeout' : rec.exitCode === 0 ? 'pass' : 'fail';
      resolve(rec);
    };

    timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      // Çocuk öldürülse bile torun süreç stdout borusunu açık tutabilir;
      // 'close' hiç gelmezse koşuyu kilitlememek için kısa bir emniyet freni.
      hardStop = setTimeout(() => {
        try {
          child.stdout?.destroy();
          child.stderr?.destroy();
        } catch {
          /* önemsiz */
        }
        finish(null, 'SIGKILL', null);
      }, 5_000);
    }, timeoutMs);

    child.stdout?.on('data', (d) => {
      stdout += d.toString();
      if (stdout.length > STREAM_CAP) stdout = stdout.slice(-STREAM_CAP);
    });
    child.stderr?.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > STREAM_CAP) stderr = stderr.slice(-STREAM_CAP);
    });
    child.on('error', (err) => finish(null, null, err));
    child.on('close', (code, signal) => finish(code, signal, null));
  });
}

// ── Rapor yazımı ─────────────────────────────────────────────────────────────
function fmtDuration(ms) {
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} sn`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m} dk ${s} sn`;
}

function mdCell(s) {
  return String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function writeMarkdown(file, summary, gates) {
  const ran = gates.filter((g) => g.status !== 'skipped-electron' && g.status !== 'skipped-unresolved');
  const fails = gates.filter((g) => g.status === 'fail');
  const timeouts = gates.filter((g) => g.status === 'timeout');
  const electrons = gates.filter((g) => g.status === 'skipped-electron');
  const unresolved = gates.filter((g) => g.status === 'skipped-unresolved');
  const slowest = [...ran].sort((a, b) => b.durationMs - a.durationMs).slice(0, 10);

  const lines = [];
  lines.push(`# Kapı Temel Kaydı — ${summary.date}`);
  lines.push('');
  lines.push(`- Üretim: ${summary.generatedAt}`);
  lines.push(`- Komut: \`node tools/gates-baseline.mjs\` · sıra: ${JOBS} iş · kapı başına zaman aşımı: ${summary.timeoutMs} ms`);
  lines.push(`- Toplam kapı: **${summary.total}** · koşulan: **${summary.ran}**`);
  lines.push(`- PASS: **${summary.pass}** · FAIL: **${summary.fail}** · timeout: **${summary.timeout}**`);
  lines.push(`- Electron sınıflı, atlandı: **${summary.skippedElectron}** · çözümlenemeyen: **${summary.skippedUnresolved}**`);
  lines.push(`- Toplam duvar süresi: ${fmtDuration(summary.totalDurationMs)} (${summary.totalDurationMs} ms)`);
  lines.push('');
  lines.push('> Sınıflandırma, kaynak yorumları sıyrıldıktan SONRA kod düzeyi kanıt aramaya dayanır (sezgisel).');
  lines.push('> "9222" tek başına yetmez; yalnız kod kanıtıyla birlikte destekleyici token olur.');
  lines.push('> Yanlış pozitif/negatif olabilir; gerekçe `matchToken` alanında JSON\'dadır.');
  lines.push('');
  if (summary.environmentNote) {
    lines.push(`> **Ortam uyarısı:** ${summary.environmentNote}`);
    lines.push('');
  }

  lines.push('## İlk 10 FAIL');
  lines.push('');
  if (!fails.length) {
    lines.push('FAIL yok.');
  } else {
    lines.push('| # | Kapı | Süre | İlk hata satırı |');
    lines.push('|---|---|---|---|');
    fails.slice(0, 10).forEach((g, i) => {
      const note = g.note ? ` — not: ${clip(g.note, 160)}` : '';
      lines.push(`| ${i + 1} | \`${g.name}\` | ${g.durationMs} ms | ${mdCell(firstErrorLine(g) + note)} |`);
    });
    if (fails.length > 10) lines.push('');
    if (fails.length > 10) lines.push(`> İlk 10 gösterildi; toplam ${fails.length} FAIL. Tam liste JSON'da.`);
  }
  lines.push('');

  if (timeouts.length) {
    lines.push('## Zaman aşımı');
    lines.push('');
    lines.push('| # | Kapı | Süre |');
    lines.push('|---|---|---|');
    timeouts.slice(0, 10).forEach((g, i) => lines.push(`| ${i + 1} | \`${g.name}\` | ${g.durationMs} ms |`));
    lines.push('');
  }

  lines.push('## En yavaş 10 kapı');
  lines.push('');
  if (!slowest.length) {
    lines.push('Koşulan kapı yok.');
  } else {
    lines.push('| # | Kapı | Sınıf | Durum | Süre |');
    lines.push('|---|---|---|---|---|');
    slowest.forEach((g, i) => {
      lines.push(`| ${i + 1} | \`${g.name}\` | ${g.className} | ${g.status} | ${g.durationMs} ms |`);
    });
  }
  lines.push('');

  lines.push(`## Electron sınıflandırılan kapılar (ilk 10 / ${electrons.length})`);
  lines.push('');
  if (!electrons.length) lines.push('Yok.');
  else {
    lines.push('| # | Kapı | matchToken |');
    lines.push('|---|---|---|');
    electrons.slice(0, 10).forEach((g, i) => lines.push(`| ${i + 1} | \`${g.name}\` | ${mdCell(g.matchToken)} |`));
  }
  lines.push('');

  lines.push('## Çözümlenemeyen betikler');
  lines.push('');
  if (!unresolved.length) lines.push('Yok.');
  else unresolved.forEach((g) => lines.push(`- \`${g.name}\` — ${g.note ?? 'bilinmeyen sebep'} (\`${g.command}\`)`));
  lines.push('');
  lines.push(`> Tam liste: \`${path.basename(file).replace(/\.md$/, '.json')}\``);
  lines.push('');
  writeFileSync(file, lines.join('\n'), 'utf8');
}

// ── Ana akış ─────────────────────────────────────────────────────────────────
async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }

  // --render: koşmadan, kayıtlı JSON'dan Markdown özetini yeniden üret.
  // (Hata satırı sezgisi iyileştirildiğinde eski koşunun raporu tazelenebilsin.)
  if (opts.render) {
    const jsonPath = path.resolve(ROOT, opts.render);
    const payload = JSON.parse(readFileSync(jsonPath, 'utf8'));
    if (!Array.isArray(payload.gates)) throw new Error('--render: JSON içinde gates[] yok');
    const mdPath = jsonPath.replace(/\.json$/i, '') + '.md';
    writeMarkdown(mdPath, payload, payload.gates);
    process.stdout.write(`[baseline] MD yeniden üretildi: ${mdPath}\n`);
    return;
  }

  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const scripts = pkg.scripts ?? {};
  let names = Object.keys(scripts).filter((n) => n.startsWith('check:')).sort();
  if (opts.only) {
    const missing = opts.only.filter((n) => !names.includes(n));
    for (const m of missing) process.stderr.write(`[baseline] uyarı: bilinmeyen kapı: ${m}\n`);
    names = names.filter((n) => opts.only.includes(n));
  }

  // Sınıflandırma tablosu (yol çözümü + kanıt taraması). Çözülemeyen betikler
  // sessizce atılmaz; kayda skipped-unresolved olarak girer.
  const gates = names.map((name) => {
    const command = String(scripts[name]);
    const target = resolveTarget(name, command);
    if (!target.ok) {
      return {
        name,
        command,
        file: command.split(/\s+/)[1] ?? null,
        className: 'unknown',
        matchToken: null,
        matchedTokens: [],
        args: [],
        exitCode: null,
        signal: null,
        timedOut: false,
        durationMs: 0,
        startedAt: null,
        status: 'skipped-unresolved',
        stdoutTail: [],
        stderrTail: [],
        note: target.reason,
      };
    }
    let text = '';
    try {
      text = readFileSync(target.abs, 'utf8');
    } catch (err) {
      return {
        name,
        command,
        file: target.raw,
        className: 'unknown',
        matchToken: null,
        matchedTokens: [],
        args: target.args,
        exitCode: null,
        signal: null,
        timedOut: false,
        durationMs: 0,
        startedAt: null,
        status: 'skipped-unresolved',
        stdoutTail: [],
        stderrTail: [],
        note: `dosya okunamadı: ${err.message}`,
      };
    }
    const cls = classify(text);
    return {
      name,
      command,
      file: target.raw,
      className: cls.className,
      matchToken: cls.matchToken,
      matchedTokens: cls.matched,
      args: target.args,
      exitCode: null,
      signal: null,
      timedOut: false,
      durationMs: 0,
      startedAt: null,
      status: cls.className === 'electron' && !opts.includeElectron ? 'skipped-electron' : 'pending',
      stdoutTail: [],
      stderrTail: [],
      timeoutMs: opts.timeout,
    };
  });

  const runList = gates.filter((g) => g.status === 'pending');
  const electronCount = gates.filter((g) => g.className === 'electron').length;
  const unresolvedCount = gates.filter((g) => g.status === 'skipped-unresolved').length;

  if (!opts.quiet) {
    process.stdout.write(`[baseline] depo: ${ROOT}\n`);
    process.stdout.write(
      `[baseline] ${gates.length} kapı: ${runList.length} koşulacak, ` +
        `${gates.length - runList.length - unresolvedCount} electron atlanacak, ` +
        `${unresolvedCount} çözümlenemedi\n`,
    );
    process.stdout.write(`[baseline] jobs=${JOBS}, kapı başına zaman aşımı=${opts.timeout} ms\n`);
  }

  const runStart = process.hrtime.bigint();
  let pass = 0;
  let fail = 0;
  let timeoutCount = 0;
  const failPreview = [];

  for (let i = 0; i < runList.length; i++) {
    const gate = runList[i];
    let rec = await runGate(gate, opts.timeout);
    // Uzun seri koşuda makine yükü tek bir kapıyı ıskalayabiliyor (ölçüldü:
    // 30+ dk sonunda zaman aşımı/erken düşüş). İddiaları GEVŞETMEDEN, düşen
    // kapı bir kez daha koşulur: gerçek regresyon iki koşuda da düşer, yük
    // kaynaklı ıskalama ikinci koşuda geçer. Yeniden deneme sayısı raporda
    // `retried` alanında AÇIKÇA görünür.
    if (rec.status !== 'pass' && !opts.noRetry) {
      const first = rec;
      await new Promise((r) => setTimeout(r, 1500));
      rec = await runGate(gate, opts.timeout);
      if (rec.status === 'pass') {
        rec.retried = true;
        rec.firstStatus = first.status;
        rec.firstError = String(first.tail || '').slice(-400);
      } else {
        rec.firstStatus = first.status;
      }
    }
    Object.assign(gate, rec);
    if (rec.status === 'pass') pass++;
    else if (rec.status === 'timeout') timeoutCount++;
    else {
      fail++;
      if (failPreview.length < 10) failPreview.push(`${rec.name} :: ${firstErrorLine(rec)}`);
    }
    if (!opts.quiet) {
      const idx = `${String(i + 1).padStart(3, ' ')}/${runList.length}`;
      const status = rec.timedOut ? 'TIMEOUT' : rec.exitCode === 0 ? 'PASS' : 'FAIL';
      process.stdout.write(
        `[${idx}] ${status.padEnd(7)} ${rec.name.padEnd(24)} ${String(rec.durationMs).padStart(7)} ms\n`,
      );
    }
  }

  const totalDurationMs = Math.round(Number(process.hrtime.bigint() - runStart) / 1e6);
  const generatedAt = new Date().toISOString();
  const date = localDateStamp(new Date());
  const retried = gates.filter((g) => g.retried === true).length;
  const summary = {
    generatedAt,
    total: gates.length,
    ran: runList.length,
    pass,
    fail,
    timeout: timeoutCount,
    retried,
    skippedElectron: gates.filter((g) => g.status === 'skipped-electron').length,
    skippedUnresolved: unresolvedCount,
    totalDurationMs,
    timeoutMs: opts.timeout,
    includeElectron: opts.includeElectron,
    jobs: JOBS,
    date,
  };

  const outJson = path.resolve(ROOT, opts.out ?? path.join('artifacts', `gates-baseline-${date}.json`));
  const outMd = outJson.endsWith('.json') ? `${outJson.slice(0, -'.json'.length)}.md` : `${outJson}.md`;
  mkdirSync(path.dirname(outJson), { recursive: true });

  const payload = { ...summary, gates };
  writeFileSync(outJson, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  writeMarkdown(outMd, summary, gates);

  // Electron sınıflandırması listesi (raporda ilk 10 gerekli).
  const electrons = gates.filter((g) => g.className === 'electron');

  process.stdout.write(
    `[baseline] özet: ran=${summary.ran} pass=${pass} fail=${fail} timeout=${timeoutCount} ` +
      `retried=${retried} ` +
      `skipped-electron=${summary.skippedElectron} skipped-unresolved=${summary.skippedUnresolved} ` +
      `süre=${fmtDuration(totalDurationMs)}\n`,
  );
  if (electronCount) {
    const verb = opts.includeElectron ? 'denendi' : 'atlandı';
    process.stdout.write(
      `[baseline] electron sınıflı ${electronCount} kapı ${verb}: ` +
        `${electrons.slice(0, 10).map((g) => g.name).join(', ')}${electronCount > 10 ? ', …' : ''}\n`,
    );
  }
  if (failPreview.length) {
    process.stdout.write('[baseline] ilk FAIL\'ler:\n');
    for (const line of failPreview) process.stdout.write(`  - ${line}\n`);
  }
  process.stdout.write(`[baseline] JSON: ${outJson}\n`);
  process.stdout.write(`[baseline] MD:   ${outMd}\n`);
}

main().catch((err) => {
  process.stderr.write(`[baseline] ölümcül: ${err?.stack ?? err}\n`);
  process.exitCode = 1;
});
