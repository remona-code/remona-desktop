// reMona — kabuk komutu ayrıştırıcısı ve risk sınıflandırıcısı (ANA SÜREÇ, saf katman).
//
// NEDEN: izin motoru (permission.js) komutu TEK bir dizge olarak görüyordu. Bu
// iki hatayı doğuruyordu:
//
//   1. ZİNCİR KÖRÜ: `echo hi && rm -rf /` bir bütün olarak deny-list'e giriyor,
//      ama `echo hi; rm -rf /` ile `bash -c "rm -rf /"` farklı sözdizimiyle
//      yazıldığında kural kaçabiliyordu. Karar PARÇA düzeyinde verilmeli.
//   2. İKAME SÖZLEŞMESİ YOKTU: `rm -rf $DIR` onaya düşüyor, ama onay kartında
//      kullanıcı `$DIR` görüyor — gerçekte silinecek dizini GÖRMÜYOR. Değeri
//      çözülemeyen komut onaylanmamalı; ajan literal yolu göndermeli.
//
// SÖZLEŞME:
//   · parse(src) → { parts, verbs, risk, readOnly, substitutions, reason }
//   · parts[]      zincirin ayrı ayrı değerlendirilen parçaları (iç içelik çözülmüş)
//   · risk         LOW < MEDIUM < HIGH < UNKNOWN (UNKNOWN fail-closed)
//   · readOnly     TÜM parçalar salt-okunur ise true (plan modu kapısı)
//   · substitutions[] onay/izin gerektiren ikame bulguları (değeri çözülemez)
//
// Bağımlılık YOK (fs/path dışında) ve yan etki YOK: bu katman yalnız karar
// üretir, hiçbir şey çalıştırmaz. Bu yüzden doğrudan test edilebilir.

'use strict';

const path = require('path');

// ── risk seviyeleri ─────────────────────────────────────────────────────────

const RISK = { LOW: 0, MEDIUM: 1, HIGH: 2, UNKNOWN: 3 };
const RISK_NAMES = ['low', 'medium', 'high', 'unknown'];

function riskName(level) {
  const n = Number(level);
  return RISK_NAMES[n] || 'unknown';
}

function riskLevel(name) {
  const i = RISK_NAMES.indexOf(String(name == null ? '' : name).trim().toLowerCase());
  return i < 0 ? RISK.UNKNOWN : i;
}

// ── zincir bölme ─────────────────────────────────────────────────────────────
//
// Tırnak, kaçış ve parantez derinliği izlenir: `"a && b"` BÖLÜNMEZ, `$(a | b)`
// tek parça sayılır (ikame olarak ayrıca işaretlenir).

const SEPARATORS = ['&&', '||', ';;', ';', '|&', '|', '\n', '\r'];

function splitChain(src) {
  const text = String(src == null ? '' : src);
  const parts = [];
  let buf = '';
  let quote = '';       // '' | '"' | "'" | '`'
  let depth = 0;        // ( [ { derinliği
  let i = 0;

  const push = () => {
    const raw = buf.trim();
    if (raw) parts.push(raw);
    buf = '';
  };

  while (i < text.length) {
    const ch = text[i];

    // Kaçış: cmd'de ^ , POSIX'te \ — ikisi de sonraki karakteri "gizler".
    // Tırnak içinde \ yalnız çift tırnak/POSIX'te anlamlıdır; yine de atlamak
    // güvenli taraftır (bölmeyi yanlışlıkla kaçırmaktansa ayırmamak).
    if (ch === '\\' && quote !== "'") {
      buf += ch;
      if (i + 1 < text.length) buf += text[i + 1];
      i += 2;
      continue;
    }
    if (ch === '^' && process.platform === 'win32' && quote === '') {
      buf += ch;
      if (i + 1 < text.length) buf += text[i + 1];
      i += 2;
      continue;
    }

    if (quote) {
      buf += ch;
      if (ch === quote) {
        // PowerShell kaçışı: ``
        if (quote === '`' && text[i + 1] === '`') { buf += text[i + 1]; i += 2; continue; }
        quote = '';
      }
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; buf += ch; i += 1; continue; }
    if (ch === '(' || ch === '[' || ch === '{') { depth += 1; buf += ch; i += 1; continue; }
    if (ch === ')' || ch === ']' || ch === '}') { depth = Math.max(0, depth - 1); buf += ch; i += 1; continue; }

    if (depth === 0) {
      const hit = SEPARATORS.find((s) => text.startsWith(s, i));
      if (hit) {
        push();
        i += hit.length;
        continue;
      }
    }
    buf += ch;
    i += 1;
  }
  push();
  return parts;
}

// ── yönlendirme (redirect) ───────────────────────────────────────────────────

// Yönlendirme YAZAR (dosya/aygıt). `2>&1` gibi akım kopyaları da yazma sayılır:
// plan modunda kabuk salt-okunur olmalı, "zararsız" istisna aramak kapıyı deler.
const REDIRECT_RE = /(^|[^0-9])(>>?|\|\||2>&1|&>|>&\d?)(?![=&])/;

function hasRedirect(part) {
  const s = String(part || '');
  // Tırnak içindeki `>` yazma değildir: `echo "a > b"`.
  let quote = '';
  let stripped = '';
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) { if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '\\' || (process.platform === 'win32' && ch === '^')) { i += 1; continue; }
    stripped += ch;
  }
  return REDIRECT_RE.test(stripped);
}

// ── iç içelik çözme ─────────────────────────────────────────────────────────
//
// `bash -c "…"`, `sh -c`, `powershell -Command "…"`, `cmd /c "…"`. Sınırlı
// derinlik (4): sonsuz `bash -c "bash -c …"` zinciri ayrıştırıcıyı kilitlemesin.

const MAX_NEST = 4;

// Argümanları tırnaklarından arındırarak ayır (komutun GERÇEKTEN koşacağı
// metni bulmak için). Kabuk kaçışlarını çözer.
function tokenize(part) {
  const s = String(part || '');
  const out = [];
  let cur = '';
  let quote = '';
  let has = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) { quote = ''; continue; }
      if (ch === '\\' && quote === '"' && i + 1 < s.length) { cur += s[i + 1]; i += 1; continue; }
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; has = true; continue; }
    if (/\s/.test(ch)) { if (has || cur) { out.push(cur); cur = ''; has = false; } continue; }
    cur += ch;
  }
  if (has || cur) out.push(cur);
  return out;
}

// WRAPPER — (program, bayrak kümesi) → iç komut nerede başlar.
// `cmd` için `/c` ve `/k`, PowerShell için `-Command`/`-c`/`-EncodedCommand`.
function unwrapOnce(part) {
  const toks = tokenize(part);
  if (toks.length < 2) return null;
  const prog = path.basename(String(toks[0]).replace(/\.exe$/i, '')).toLowerCase();
  const rest = toks.slice(1);

  const shellFlags = new Set(['-c', '-lc', '-ic', '--command', '-command', '/c', '/k', '/r']);
  const isShell = ['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'powershell', 'pwsh', 'cmd', 'cmd.exe'].includes(prog);
  if (!isShell) return null;

  for (let i = 0; i < rest.length; i += 1) {
    const flag = String(rest[i]).toLowerCase();
    // PowerShell: -Command/-c ; cmd: /c /k ; POSIX: -c
    if (shellFlags.has(flag)) {
      const inner = rest.slice(i + 1).join(' ');
      if (!inner.trim()) return null;
      return inner;
    }
    // -EncodedCommand: base64 çözülmeden İNCELENEMEZ → UNKNOWN (fail-closed).
    if (flag === '-encodedcommand' || flag === '-e' || flag === '-ec') {
      return { opaque: true };
    }
    // `bash -lc "…"` gibi birleşik bayraklar: -<harfler> içinde c varsa.
    if (/^-[a-z]+$/i.test(flag) && prog !== 'cmd' && /c/.test(flag)) {
      const inner = rest.slice(i + 1).join(' ');
      if (inner.trim()) return inner;
    }
    // İlk bayrak olmayan andan sonrası programın kendi argümanlarıdır.
    if (!flag.startsWith('-') && !flag.startsWith('/')) break;
  }
  return null;
}

function unwrap(part, depth = 0) {
  if (depth >= MAX_NEST) return { text: part, opaque: false, nested: depth };
  const r = unwrapOnce(part);
  if (r == null) return { text: part, opaque: false, nested: depth };
  if (typeof r === 'object' && r.opaque) return { text: part, opaque: true, nested: depth };
  const inner = unwrap(r, depth + 1);
  return { text: inner.text, opaque: inner.opaque, nested: inner.nested };
}

// ── ikame (substitution) kapısı ─────────────────────────────────────────────
//
// KURAL: değeri ÇALIŞMA ANINDA belirlenen komut onaylanmaz. Kullanıcı onay
// kartında gerçek hedefi görmüyorsa onay bilinçli değildir.
//
// KAPSAM: yalnız onay/izin GEREKTİREN komutlarda uygulanır (aşağıdaki
// needsApproval). `ls $HOME` gibi salt-okunur komutlar serbest kalır — aksi
// hâlde ajan kendi ortamını keşfedemezdi.

const SUBSTITUTIONS = [
  // Süslü parantezli değişken: ${VAR}, ${VAR:-varsayılan}
  [/\$\{[^}]*\}/g, 'değişken (${…})'],
  // POSIX değişkenleri: $VAR, ${VAR}, $1, $@, $?, $#
  [/\$(?!\()([A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])/g, 'değişken ($VAR)'],
  // Komut ikamesi: $(…) ve `…`
  [/\$\(/g, 'komut ikamesi ($(…))'],
  // Aritmetik: $((…))
  [/\$\(\(/g, 'aritmetik ikame ($((…)))'],
  // Süreç ikamesi: <(…) ve >(…)
  [/[<>]\(/g, 'süreç ikamesi (<(…))'],
  // backtick (POSIX komut ikamesi)
  [/`/g, 'komut ikamesi (`…`)'],
  // cmd.exe: %VAR%
  [/%[A-Za-z_][A-Za-z0-9_]*%/g, 'cmd değişkeni (%VAR%)'],
  // cmd gecikmeli genişletme: !VAR!
  [/![A-Za-z_][A-Za-z0-9_]*!/g, 'cmd gecikmeli değişkeni (!VAR!)'],
  // PowerShell alt ifadesi: $(…) zaten yukarıda; $env:VAR
  [/\$env:[A-Za-z_][A-Za-z0-9_]*/gi, 'PowerShell ortam değişkeni ($env:VAR)'],
];

function findSubstitutions(text) {
  const s = String(text || '');
  const hits = [];
  for (const [re, label] of SUBSTITUTIONS) {
    re.lastIndex = 0;
    if (re.test(s)) hits.push(label);
  }
  return Array.from(new Set(hits));
}

// ── salt-okunur komut sınıflandırması (plan modu kapısı) ────────────────────
//
// Yalnız AÇIK listedeki programlar ve ALT KOMUTLAR salt-okunur sayılır.
// Bilinmeyen program → salt-okunur DEĞİL (fail-closed): plan modunda
// çalıştırılmaz, model "plan modunda yalnız okuma" geri bildirimini alır.

// Argümansız salt-okunur programlar.
const READ_ONLY_PROGRAMS = new Set([
  'ls', 'dir', 'pwd', 'cd', 'echo', 'type', 'cat', 'head', 'tail', 'wc',
  'find', 'findstr', 'grep', 'rg', 'ag', 'which', 'where', 'whereis',
  'stat', 'file', 'du', 'df', 'tree', 'sort', 'uniq', 'cut', 'tr',
  'date', 'whoami', 'hostname', 'uname', 'env', 'printenv', 'set',
  'ps', 'tasklist', 'get-childitem', 'get-content', 'select-string',
  'get-location', 'test-path', 'resolve-path', 'get-item', 'measure-object',
  'git', 'npm', 'pnpm', 'yarn', 'node', 'python', 'python3', 'pip',
  'cargo', 'go', 'dotnet', 'java', 'rustc', 'tsc', 'eslint', 'prettier',
  'jq', 'sed', 'awk', 'diff', 'cmp', 'md5sum', 'sha256sum', 'certutil',
]);

// Program → izinli alt komut kümeleri. Program burada VARSA yalnız listelenen
// alt komutlar geçer; burada YOKSA programın kendisi salt-okunur sayılır.
const SUBCOMMAND_ALLOW = {
  git: new Set([
    'status', 'diff', 'log', 'show', 'rev-parse', 'describe', 'shortlog',
    'blame', 'ls-files', 'ls-tree', 'ls-remote', 'cat-file', 'whatchanged',
    'grep', 'count-objects', 'show-ref', 'for-each-ref', 'reflog',
  ]),
  npm: new Set(['ls', 'list', 'view', 'v', 'outdated', 'why', 'root', 'prefix']),
  pnpm: new Set(['ls', 'list', 'why', 'outdated', 'root']),
  yarn: new Set(['list', 'why', 'info', 'outdated']),
  pip: new Set(['list', 'show', 'freeze', 'check']),
  // Derleyici/çalıştırıcı ailesi: YALNIZ sürüm/yardım bayrağı salt-okunur.
  // `node build.js`, `python x.py`, `cargo build` KOD ÇALIŞTIRIR ya da diske
  // yazar — bunları salt-okunur saymak plan modu kapısını delerdi.
  node: new Set(['--version', '-v', '--help', '-h']),
  python: new Set(['--version', '-V', '--help', '-h']),
  python3: new Set(['--version', '-V', '--help', '-h']),
  java: new Set(['-version', '--version']),
  rustc: new Set(['--version', '-V']),
  tsc: new Set(['--version', '-v']),
  cargo: new Set(['tree', 'metadata', '--version', '-V']),
  go: new Set(['list', 'version', 'env']),
  dotnet: new Set(['--info', '--version', '--list-sdks', '--list-runtimes']),
  sed: new Set([]),           // sed -i yazar; argüman kapısı aşağıda
  awk: new Set([]),           // awk system() çağırabilir
};

// Program → argüman kapıları: bu kalıp görülürse salt-okunur DEĞİL.
const ARG_WRITE_PATTERNS = [
  [/\s-i\b/, 'yerinde düzenleme (-i)'],
  [/\s--in-place\b/, 'yerinde düzenleme (--in-place)'],
  [/\s--fix\b/, 'otomatik düzeltme (--fix)'],
  [/\s--write\b/, 'yerinde yazma (--write)'],
  [/-delete\b/, 'silme (-delete)'],
  [/-exec\b|-execdir\b/, 'komut çalıştırma (-exec)'],
  [/-ok\b/, 'komut çalıştırma (-ok)'],
];

// Alt komut düzeyinde yazma bayrakları: `git branch -D`, `git remote add`…
const GIT_WRITE_SUB = new Set([
  'add', 'commit', 'push', 'pull', 'fetch', 'merge', 'rebase', 'reset',
  'checkout', 'switch', 'restore', 'clean', 'rm', 'mv', 'stash', 'apply',
  'cherry-pick', 'revert', 'tag', 'init', 'clone', 'config', 'remote',
  'branch', 'gc', 'prune', 'am', 'format-patch',
]);

// git alt komutu YAZMA mı? `branch`/`config`/`remote`/`tag` yalnız OKUMA
// bayraklarıyla salt-okunurdur; aksi hâlde yazma sayılır (fail-closed).
function gitIsReadOnly(args) {
  const sub = String(args[0] || '').toLowerCase();
  if (!sub) return true; // `git` tek başına: yardım metni
  if (!GIT_WRITE_SUB.has(sub)) return true;
  const rest = args.slice(1).map((a) => String(a).toLowerCase());
  const readFlags = new Set(['-a', '-l', '--list', '-v', '--verbose', '-r', '--remotes', '-d', '--get', '--get-all', '--list-all']);
  if (sub === 'branch' || sub === 'tag' || sub === 'remote' || sub === 'config' || sub === 'stash') {
    return rest.length > 0 && rest.every((a) => readFlags.has(a));
  }
  if (sub === 'fetch') return rest.includes('--dry-run');
  return false;
}

// classifyPart — tek (iç içeliği çözülmüş) parça için karar.
function classifyPart(raw) {
  const text = String(raw || '').trim();
  if (!text) return { risk: RISK.LOW, readOnly: true, reason: '', program: '', args: [] };
  if (hasRedirect(text)) {
    return { risk: RISK.MEDIUM, readOnly: false, reason: 'yönlendirme dosya/aygıt yazar', program: '', args: [] };
  }
  const toks = tokenize(text);
  const program = path.basename(String(toks[0] || '').replace(/\.exe$/i, '')).toLowerCase();
  const args = toks.slice(1);

  // 1) Yıkıcı kalıplar → HIGH (izin motoru bunları zaten reddediyor; burada
  //    risk seviyesi olarak da görünür ki eşik mantığı tek yerden yürüsün).
  if (HIGH_RISK.some(([re]) => { re.lastIndex = 0; return re.test(text); })) {
    return { risk: RISK.HIGH, readOnly: false, reason: 'yıkıcı/yayıcı komut kalıbı', program, args };
  }

  // 2) Bilinmeyen program → UNKNOWN (fail-closed: eşik ne olursa olsun sorulur).
  if (!READ_ONLY_PROGRAMS.has(program)) {
    return { risk: RISK.UNKNOWN, readOnly: false, reason: `tanınmayan program (${program || 'boş'})`, program, args };
  }

  // 3) Argüman düzeyinde yazma bayrağı.
  for (const [re, label] of ARG_WRITE_PATTERNS) {
    if (re.test(text)) {
      return { risk: RISK.MEDIUM, readOnly: false, reason: label, program, args };
    }
  }

  // 4) Alt komut kapısı.
  if (SUBCOMMAND_ALLOW[program]) {
    if (program === 'git') {
      if (!gitIsReadOnly(args)) {
        return { risk: RISK.MEDIUM, readOnly: false, reason: `git ${String(args[0] || '').toLowerCase()} yazar`, program, args };
      }
      return { risk: RISK.LOW, readOnly: true, reason: '', program, args };
    }
    const sub = String(args[0] || '').toLowerCase();
    if (!sub) return { risk: RISK.LOW, readOnly: true, reason: '', program, args };
    if (!SUBCOMMAND_ALLOW[program].has(sub)) {
      return { risk: RISK.MEDIUM, readOnly: false, reason: `${program} ${sub} salt-okunur değil`, program, args };
    }
    return { risk: RISK.LOW, readOnly: true, reason: '', program, args };
  }

  return { risk: RISK.LOW, readOnly: true, reason: '', program, args };
}

// HIGH_RISK — veri yok eden / sistem değiştiren kalıplar. agent.js'in
// DENY_RULES'u bunların çoğunu zaten reddediyor; burada risk sınıfı olarak
// tekrar edilir çünkü sınıflandırma İZİN kararından ayrı bir tüketicidir
// (risk eşiği, plan modu kapısı, kural editörü önizlemesi).
const HIGH_RISK = [
  [/\brm\s+-[a-z]*[rf]/i],
  [/\bdel\s+\/[a-z]*[sqf]/i],
  [/\brd\s+\/s|\brmdir\s+\/s/i],
  [/\b(Remove-Item|ri)\b[^|;&\n]*-(Recurse|Force)/i],
  [/\bformat\s+[a-z]:/i],
  [/\bdiskpart\b|\bmkfs\b/i],
  [/\bgit\s+push\b[^|;&]*(--force|-f)\b/i],
  [/\bgit\s+reset\s+--hard\b/i],
  [/\bgit\s+clean\s+-[a-z]*[fdx]/i],
  [/\b(curl|wget|iwr|irm|Invoke-WebRequest)\b[^|;&]*\|\s*(sudo\s+)?(ba|z|k|da)?sh\b/i],
  [/\b(Invoke-WebRequest|iwr|irm|curl|wget)\b[^|;&]*\|\s*(iex|Invoke-Expression|powershell|pwsh)\b/i],
  [/\b(shutdown|reboot|poweroff|Stop-Computer|Restart-Computer)\b/i],
  [/\breg\s+delete\b/i],
  [/\b(wevtutil\s+cl|Clear-EventLog)\b/i],
  [/\bvssadmin\s+delete\b|\bwmic\s+shadowcopy\b/i],
  [/\brobocopy\b[^|;&]*\/mir\b/i],
  [/\b(wipefs|shred)\b/i],
];

// ── yol normalizasyonu ──────────────────────────────────────────────────────

// normalizePath — `..`, `.`, `~`, sürücü-göreli yolları çözer.
// Döner: { path, changed, notes[] }
// Sözleşme: DİZGE KARŞILAŞTIRMASI için sabit bir biçim üretir (POSIX ayraç,
// mutlak yol). 8.3 kısa adı sözlüksel olarak ÇÖZÜLEMEZ — ayrıca işaretlenir.
const SHORT_NAME_RE = /^[A-Za-z0-9_~!#$%&'(){}@^-]{1,8}(\.[A-Za-z0-9]{0,3})?$/;

function looksLikeShortName(segment) {
  const s = String(segment || '');
  if (s === '.' || s === '..') return false;
  if (!/~\d/.test(s) && !/^\d{1,6}$/.test(s) && s.length > 8) return false;
  // `PROGRA~1` gibi bir tilde-sayı deseni 8.3'ün kesin işaretidir.
  return /[A-Za-z0-9_]{1,7}~\d/.test(s) || (s.length <= 8 && /\.\d{0,3}$/.test(s) && /~/.test(s));
}

function normalizePath(input, opts = {}) {
  const raw = String(input == null ? '' : input).trim();
  const notes = [];
  if (!raw) return { path: '', changed: false, notes };

  let p = raw.replace(/"/g, '');
  let out = p;

  // Tilde: `~`, `~/x`, `~\x`
  if (/^~([\\/]|$)/.test(p)) {
    const home = opts.home || process.env.HOME || process.env.USERPROFILE || '';
    if (home) {
      out = home + p.slice(1);
      notes.push('tilde (~) ev dizinine çevrildi');
    } else {
      notes.push('tilde (~) çözülemedi (ev dizini bilinmiyor)');
    }
  }

  const cwd = opts.cwd || process.cwd();
  // Sürücü-göreli: `C:foo` (mutlak DEĞİL — sürücünün o anki dizinine göre).
  if (/^[A-Za-z]:(?![\\/])/.test(out)) {
    notes.push('sürücü-göreli yol (C:foo) — mutlak değil');
    out = out.slice(0, 2) + '\\' + out.slice(2);
  }

  const posix = out.replace(/\\/g, '/');
  const isAbs = /^([A-Za-z]:)?\//.test(posix);
  const base = isAbs ? '' : cwd.replace(/\\/g, '/');
  const joined = isAbs ? posix : (base ? base.replace(/\/+$/, '') + '/' + posix : posix);

  // Sözlüksel `..` çözümü: kökü aşan `..` YUTULMAZ (clamp) — `rm ../../..`
  // sessizce köke dönüşmesin diye.
  const segs = [];
  let prefix = '';
  const driveMatch = joined.match(/^([A-Za-z]:)/);
  if (driveMatch) { prefix = driveMatch[1]; }
  const body = joined.slice(prefix.length);
  let escapedRoot = false;
  for (const seg of body.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (segs.length) segs.pop();
      else escapedRoot = true;
      continue;
    }
    if (looksLikeShortName(seg)) notes.push(`8.3 kısa ad olabilir: ${seg}`);
    segs.push(seg);
  }
  const normalized = prefix + '/' + segs.join('/');
  if (normalized !== raw.replace(/\\/g, '/')) notes.push('yol normalleştirildi');
  if (escapedRoot) notes.push('kökün üstüne çıkan `..` sınırlandı');

  return { path: normalized, changed: normalized !== raw.replace(/\\/g, '/'), notes };
}

// ── onay gereksinimi ───────────────────────────────────────────────────────
//
// İkame kapısı ve risk eşiği YALNIZ onay gerektiren komutlarda uygulanır.
// Salt-okunur komutlar (plan modu dahil) serbesttir.

function needsApproval(parsed) {
  if (!parsed) return true;
  if (parsed.risk === RISK.HIGH) return true;
  if (parsed.risk === RISK.UNKNOWN) return true;
  if (parsed.readOnly) return false;
  return true;
}

// ── ana giriş ──────────────────────────────────────────────────────────────

// parse — komutu zincir + iç içelik + ikame + risk açısından çözer.
// Döner: {
//   parts: [{ raw, text, risk, readOnly, reason, program, args, substitutions, nesting }],
//   verbs: string[]            — program adları (kural editörü önizlemesi için)
//   risk: number               — EN YÜKSEK parça riski
//   readOnly: boolean          — TÜM parçalar salt-okunur
//   substitutions: string[]    — onay gerektiren parçalarda bulunan ikameler
//   opaque: boolean            — çözülemeyen iç içelik (-EncodedCommand)
//   reason: string
// }
function parse(src) {
  const raw = String(src == null ? '' : src);
  const coarse = splitChain(raw);
  const parts = [];
  let opaque = false;

  for (const piece of coarse) {
    const u = unwrap(piece);
    if (u.opaque) opaque = true;
    const inner = String(u.text || '');
    // İç içelik çözüldükten sonra ALT ZİNCİR de bölünür: `bash -c "a && b"`.
    const sub = inner === piece ? [inner] : splitChain(inner);
    for (const s of sub) {
      const c = classifyPart(s);
      const substitutions = c.readOnly ? [] : findSubstitutions(s);
      parts.push({
        raw: piece,
        text: s,
        risk: substitutions.length ? Math.max(c.risk, RISK.MEDIUM) : c.risk,
        readOnly: c.readOnly,
        reason: c.reason,
        program: c.program,
        args: c.args,
        substitutions,
        nesting: u.nested || 0,
      });
    }
  }

  if (!parts.length) {
    return { parts, verbs: [], risk: RISK.LOW, riskName: 'low', readOnly: true, substitutions: [], opaque: false, reason: '' };
  }

  if (opaque) {
    // -EncodedCommand: metni incelenemez → UNKNOWN, onay ister, plan modunda koşmaz.
    return {
      parts,
      verbs: parts.map((p) => p.program).filter(Boolean),
      risk: RISK.UNKNOWN,
      riskName: 'unknown',
      readOnly: false,
      substitutions: [],
      opaque: true,
      reason: 'kodlanmış komut (-EncodedCommand) incelenemiyor',
    };
  }

  const riskParts = parts.reduce((m, p) => Math.max(m, p.risk), RISK.LOW);
  // Boru hattı örüntüleri (`curl … | sh`) ZİNCİR BÖLÜNÜNCE kaybolur: her parça
  // tek başına zararsız görünür. Bu yüzden HIGH kalıpları bir de TÜM metin
  // üzerinde denenir — ayrıştırıcının kendi bölmesi kapıyı delmemeli.
  const wholeHigh = HIGH_RISK.some(([re]) => { re.lastIndex = 0; return re.test(raw); });
  const risk = wholeHigh ? RISK.HIGH : riskParts;
  const readOnly = parts.every((p) => p.readOnly) && !wholeHigh;
  const substitutions = Array.from(new Set(parts.flatMap((p) => p.substitutions)));
  const reason = parts.find((p) => p.reason) ? parts.find((p) => p.reason).reason : '';

  return {
    parts,
    verbs: Array.from(new Set(parts.map((p) => p.program).filter(Boolean))),
    risk,
    readOnly,
    substitutions,
    opaque: false,
    reason,
  };
}

// shellDecision — TEK karar noktası: izin motoru ve ajan döngüsü buradan
// okur. `threshold` kullanıcı ayarıdır: bu seviyeye KADAR olan risk otomatik
// onaylanır; üstü sorulur. UNKNOWN her zaman sorulur (fail-closed).
//
// Döner: { effect: 'allow'|'ask'|'deny', risk, riskName, readOnly, substitutions,
//          needsApproval, reason }
function shellDecision(command, opts = {}) {
  const p = parse(command);
  const threshold = opts.threshold == null ? RISK.LOW : Number(opts.threshold);
  let effect;

  if (p.risk === RISK.HIGH) {
    effect = opts.denyHigh === false ? 'ask' : 'deny';
  } else if (p.substitutions.length && needsApproval(p)) {
    // Değeri çözülemeyen ikame: onay kartı gerçeği göstermez → reddet.
    effect = 'deny';
  } else if (p.opaque) {
    effect = 'ask';
  } else if (p.readOnly) {
    effect = 'allow';
  } else if (p.risk <= threshold && p.risk !== RISK.UNKNOWN) {
    effect = 'allow';
  } else {
    effect = 'ask';
  }

  const reason = p.substitutions.length && needsApproval(p)
    ? `değeri çözülemeyen ikame (${p.substitutions.join(', ')}); komutu literal değerlerle yeniden gönder`
    : p.reason;

  return {
    effect,
    risk: p.risk,
    riskName: riskName(p.risk),
    readOnly: p.readOnly,
    substitutions: p.substitutions,
    opaque: p.opaque,
    needsApproval: needsApproval(p),
    reason,
    parsed: p,
  };
}

// planModeDecision — plan modunda kabuk kapısı: YALNIZ salt-okunur komut.
// Reddedilen komut için modele sözleşme metni döner (araç sonucu olarak).
function planModeDecision(command) {
  const p = parse(command);
  if (p.readOnly && !p.opaque) return { allow: true, reason: '', parsed: p };
  return {
    allow: false,
    reason: `plan modunda yalnız salt-okunur komutlar çalışır (${p.reason || 'komut yazıyor'}). `
      + 'Dosya/kabuk değiştiren iş için modu "Otomatik düzenle" ya da "Tam erişim" yap.',
    parsed: p,
  };
}

// ── ağ politikası (allowNetwork:false iken ZORLANIR) ────────────────────────
//
// NEDEN: sandbox politikası bugüne kadar ağ kısıtını "belgeler, zorlamaz"
// diyordu. Windows Job Object ağı kesemez (AppContainer ağ yalıtımı yönetici
// ve ayrı bir profil ister); dürüst çözüm komut DÜZEYİNDE uygulamaktır:
// ağı GEREKTİREN program görülürse `allowNetwork:false` iken komut reddedilir.
// Sınır açıkça yazılır: tanınmayan bir program ağa çıkabilir — bu bir kural
// motoru, güvenlik duvarı değildir.
const NETWORK_PROGRAMS = new Set([
  'curl', 'wget', 'aria2c', 'nc', 'ncat', 'netcat', 'ssh', 'scp', 'sftp',
  'ftp', 'telnet', 'bitsadmin', 'mshta', 'start-bitstransfer',
  'invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm',
]);

// Alt komutu ağ gerektiren programlar.
const NETWORK_SUBCOMMANDS = new Map([
  ['git', new Set(['clone', 'fetch', 'pull', 'push', 'ls-remote', 'submodule', 'remote'])],
  ['npm', new Set(['install', 'i', 'add', 'ci', 'publish', 'view', 'search', 'update', 'audit', 'outdated'])],
  ['pnpm', new Set(['install', 'i', 'add', 'publish', 'update', 'audit', 'outdated'])],
  ['yarn', new Set(['install', 'add', 'publish', 'upgrade', 'audit', 'outdated'])],
  ['pip', new Set(['install', 'download', 'search'])],
  ['pip3', new Set(['install', 'download', 'search'])],
  ['cargo', new Set(['install', 'publish', 'update', 'fetch', 'add'])],
  ['go', new Set(['get', 'install'])],
  ['docker', new Set(['pull', 'push', 'login', 'logout'])],
  ['winget', new Set(['install', 'upgrade', 'search', 'source'])],
  ['choco', new Set(['install', 'upgrade', 'update'])],
  ['scoop', new Set(['install', 'update', 'bucket'])],
  ['gh', new Set(['api', 'auth', 'release', 'repo'])],
  ['az', new Set(['login', 'rest', 'acr'])],
  ['aws', new Set(['s3', 'ecr', 'sts', 'configure'])],
  ['npx', new Set([])],   // her çalıştırma paket indirebilir
  ['deno', new Set(['install', 'run'])],
]);

// networkUse — komut ağa çıkıyor mu? Zincirin HER parçası taranır (parça
// düzeyinde karar, tüm-dize tahmininden güvenilirdir).
function networkUse(command) {
  const p = parse(command);
  const matched = [];
  for (const part of p.parts) {
    const prog = String(part.program || '').toLowerCase();
    const args = Array.isArray(part.args) ? part.args.map((x) => String(x).toLowerCase()) : [];
    if (NETWORK_PROGRAMS.has(prog)) {
      matched.push(prog);
      continue;
    }
    if (prog === 'certutil' && args.some((a) => a === '-urlcache' || a === '/urlcache')) {
      matched.push('certutil -urlcache');
      continue;
    }
    const subs = NETWORK_SUBCOMMANDS.get(prog);
    if (subs) {
      const sub = args.find((a) => !a.startsWith('-')) || '';
      if (subs.size === 0) matched.push(prog);
      else if (subs.has(sub)) matched.push(prog + ' ' + sub);
    }
  }
  return { network: matched.length > 0, matched };
}

// networkDecision — ağ politikası kararı. `allowNetwork` false iken ağ
// gerektiren komut DENY'dir (sessizce çalıştırılmaz).
function networkDecision(command, options) {
  const allowNetwork = !(options && options.allowNetwork === false);
  const use = networkUse(command);
  if (allowNetwork || !use.network) {
    return { effect: 'allow', network: use.network, matched: use.matched, reason: '' };
  }
  return {
    effect: 'deny',
    network: true,
    matched: use.matched,
    reason: `ağ kapalı: "${use.matched.join(', ')}" ağ erişimi gerektirir (allowNetwork:false)`,
  };
}

module.exports = {
  RISK,
  RISK_NAMES,
  riskName,
  riskLevel,
  splitChain,
  tokenize,
  hasRedirect,
  unwrap,
  findSubstitutions,
  classifyPart,
  normalizePath,
  looksLikeShortName,
  needsApproval,
  parse,
  shellDecision,
  planModeDecision,
  NETWORK_PROGRAMS,
  NETWORK_SUBCOMMANDS,
  networkUse,
  networkDecision,
  HIGH_RISK,
  READ_ONLY_PROGRAMS,
};
