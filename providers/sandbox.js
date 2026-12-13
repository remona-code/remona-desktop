// reMona — komut yürütme sandbox'ı (ANA SÜREÇ).
//
// NEDEN: model bir kabuk komutu çalıştırdığında süreç reMona'nın TÜM
// ortamını, tüm dosya sistemini ve sınırsız süreyi devralıyordu. Uzun süren
// bir komut uygulamayı kilitliyor, sırlar (token/anahtar) çocuğa miras
// kalıyor ve öldürme yalnız doğrudan çocuğu vuruyordu (torun süreçler
// hayatta kalıyordu).
//
// SÖZLEŞME (dürüstlük ilkesi — yapamadığımızı vaat etmiyoruz):
//   · GERÇEKTEN zorunlu kılınanlar:
//       – ortam allowlist'i + SIR SÜZGECİ (TOKEN/SECRET/KEY/PASSWORD...)
//       – çalışma dizini hapsi (kök dışına cwd verilmez)
//       – süre tavanı + SÜREÇ AĞACI öldürme (taskkill /T /F; POSIX'te grup)
//       – çıktı bayt tavanı (bellek şişmesi yok)
//       – yazma hedefi allowlist'i (araçların yazma kapısı için)
//       – Windows Job Object (providers/winjob.js): bellek/süreç tavanı +
//         KILL_ON_JOB_CLOSE ile TORUN süreçlerin de ölmesi (kurulabiliyorsa)
//       – ağ politikası: allowNetwork:false iken ağı GEREKTİREN komut reddedilir
//         (cmd-parse.networkDecision; komut düzeyi kural, güvenlik duvarı değil)
//   · ZORUNLU KILINMAYAN (raporlanır, gizlenmez):
//       – Job Object kurulamazsa `detectBackend()` bunu `jobObject:false` +
//         NEDEN olarak söyler; komut yine çalışır (fail-open ama görünür).
//       – bwrap (POSIX) bu sürümde yok.
//         Çocuk süreç kendi başına her yere yazabilir; yazma allowlist'i
//         reMona'nın KENDİ dosya araçları için geçerlidir.
//
// Yan etki: süreç başlatır (yalnız `run` çağrıldığında).

'use strict';

const path = require('path');
const { spawn } = require('child_process');
const winjob = require('./winjob');
const cmdparse = require('./cmd-parse');

const IS_WIN = process.platform === 'win32';

// Varsayılan politika — kapatıcı (fail-closed) değerler.
const DEFAULT_POLICY = {
  maxMs: 120000,          // süre tavanı
  maxOutputBytes: 1024 * 1024, // toplam çıktı tavanı (stdout+stderr)
  killGraceMs: 1500,      // SIGTERM sonrası bekleme
  allowNetwork: false,    // belgelenir; teknik olarak zorlanmaz
  writableRoots: null,    // null = yalnız kök
  envAllow: null,         // null = DEFAULT_ENV_ALLOW
};

// Çocuğa geçmesine izin verilen ortam değişkenleri (allowlist).
// Windows'ta SystemRoot/PATH olmadan node bile başlamaz.
const DEFAULT_ENV_ALLOW = [
  'PATH', 'Path', 'PATHEXT', 'SYSTEMROOT', 'SystemRoot', 'WINDIR',
  'COMSPEC', 'ComSpec', 'TEMP', 'TMP', 'HOME', 'USERPROFILE',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'SHELL',
  'NODE_PATH', 'NODE_OPTIONS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
];

// Sır sayılan adlar: allowlist'te olsa bile GEÇMEZ.
const SECRET_PATTERNS = [
  /(^|_)(TOKEN|SECRET|PASSWORD|PASSWD|PWD|APIKEY|API_KEY|PRIVATE_KEY|PRIVKEY|CREDENTIAL|CREDENTIALS|AUTH|COOKIE|SESSION)(_|$)/i,
  /_KEY$/i,
  /^AWS_/i,
  /^AZURE_/i,
  /^GCP_/i,
  /^GITHUB_/i,
  /^OPENAI_/i,
  /^ANTHROPIC_/i,
  /^RE[A-Z]*_SECRET/i,
];

// isSecretName — değişken adı sır mı?
function isSecretName(name) {
  const n = String(name || '');
  if (!n) return false;
  return SECRET_PATTERNS.some((re) => re.test(n));
}

// validatePolicy — politikayı doğrular; geçersiz alan sessizce yutulmaz.
function validatePolicy(policy) {
  const p = { ...DEFAULT_POLICY, ...(policy || {}) };
  const errors = [];
  for (const k of ['maxMs', 'maxOutputBytes', 'killGraceMs']) {
    if (!Number.isFinite(p[k]) || p[k] <= 0) errors.push(`${k} pozitif sayı olmalı`);
  }
  if (p.maxMs > 30 * 60 * 1000) errors.push('maxMs 30 dakikayı aşamaz');
  if (p.maxOutputBytes > 64 * 1024 * 1024) errors.push('maxOutputBytes 64 MiB\'ı aşamaz');
  if (typeof p.allowNetwork !== 'boolean') errors.push('allowNetwork boolean olmalı');
  if (p.writableRoots !== null && !Array.isArray(p.writableRoots)) errors.push('writableRoots dizi ya da null olmalı');
  if (p.envAllow !== null && !Array.isArray(p.envAllow)) errors.push('envAllow dizi ya da null olmalı');
  return { ok: errors.length === 0, errors, policy: p };
}

// buildEnv — çocuğa gidecek ortam: allowlist ∧ sır süzgeci.
//
// Döner: { env, dropped: [ad...] } — düşenler GÖRÜNÜR (sessiz sızıntı yok).
function buildEnv(baseEnv, policy) {
  const p = { ...DEFAULT_POLICY, ...(policy || {}) };
  const src = baseEnv || process.env || {};
  const allow = new Set(p.envAllow || DEFAULT_ENV_ALLOW);
  const env = {};
  const dropped = [];
  for (const [k, v] of Object.entries(src)) {
    if (v === undefined || v === null) continue;
    if (!allow.has(k)) { dropped.push(k); continue; }
    if (isSecretName(k)) { dropped.push(k); continue; }
    env[k] = String(v);
  }
  return { env, dropped };
}

// resolveWritable — yazma hedefi izinli köklerin içinde mi?
function resolveWritable(root, target, policy) {
  const p = { ...DEFAULT_POLICY, ...(policy || {}) };
  const base = path.resolve(String(root || '.'));
  const roots = (p.writableRoots && p.writableRoots.length ? p.writableRoots : [base])
    .map((r) => path.resolve(base, String(r)));
  const raw = String(target == null ? '' : target).trim();
  if (!raw) return { ok: false, reason: 'boş yol' };
  const abs = path.resolve(base, raw);
  for (const r of roots) {
    if (abs === r || abs.startsWith(r + path.sep)) return { ok: true, abs };
  }
  return { ok: false, reason: 'yazma hedefi izinli köklerin dışında', abs };
}

// detectBackend — bu makinede hangi izolasyon GERÇEKTEN var?
//
// Dürüst rapor: Job Object katmanı (providers/winjob.js) kurulabiliyorsa
// `jobObject:true`; kurulamıyorsa false ve NEDEN. Çağıran taraf kullanıcıya
// "sandbox var" diyemez — bu yüzden alan tahmin değil ölçümdür.
function detectBackend() {
  const win = IS_WIN;
  let wsl = false;
  try {
    wsl = win && require('fs').existsSync('\\\\wsl$\\');
  } catch {
    wsl = false;
  }
  let job = { supported: false, active: false, reason: 'yalnız Windows', lastError: '' };
  try {
    job = winjob.detect();
  } catch (e) {
    job = { supported: false, active: false, reason: String((e && e.message) || e), lastError: '' };
  }
  const jobObject = win && job.supported === true;
  return {
    platform: process.platform,
    // Süreç ağacı öldürme her iki platformda da var.
    treeKill: true,
    // Env allowlist + sır süzgeci saf JS ile her yerde çalışır.
    envFilter: true,
    // Windows'ta gerçek Job Object katmanı: bellek/süreç tavanı +
    // KILL_ON_JOB_CLOSE (torunlar dahil). POSIX'te yok.
    jobObject,
    jobActive: job.active === true,
    jobReason: job.supported ? (job.lastError || '') : (job.reason || ''),
    bwrap: false,
    wsl,
    note: jobObject
      ? 'Süreç ağacı, ortam süzgeci, çıktı tavanı ve Job Object (bellek/süreç tavanı, torunları kapsayan sonlandırma) zorunlu.'
      : 'Süreç ağacı, ortam süzgeci ve çıktı tavanı zorunlu; OS düzeyi Job Object bu makinede kurulamadı.',
  };
}

// describe — arayüz/araç çıktısı için politika özeti.
function describe(policy) {
  const { ok, errors, policy: p } = validatePolicy(policy);
  const b = detectBackend();
  const lines = [
    `süre tavanı: ${Math.round(p.maxMs / 1000)} sn`,
    `çıktı tavanı: ${Math.round(p.maxOutputBytes / 1024)} KiB`,
    `ağ: ${p.allowNetwork ? 'izinli (belgelenir)' : 'kapalı (ağı gerektiren komut reddedilir)'}`,
    `ortam: allowlist + sır süzgeci`,
    `izolasyon: ${b.treeKill ? 'süreç ağacı' : 'yok'}${b.jobObject ? ' + Job Object' : ''}${b.bwrap ? ' + bwrap' : ''}`,
  ];
  if (!b.jobObject && b.jobReason) lines.push(`Job Object YOK: ${b.jobReason}`);
  if (!ok) lines.push(`POLİTİKA HATASI: ${errors.join('; ')}`);
  return lines.join('\n');
}

// killTree — süreç AĞACINI öldürür (torunlar dahil).
function killTree(pid, signal) {
  const id = Number(pid);
  if (!Number.isFinite(id) || id <= 0) return false;
  try {
    if (IS_WIN) {
      // /T = ağaç, /F = zorla.
      spawn('taskkill', ['/PID', String(id), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      return true;
    }
    // POSIX: kendi grubunu kurduysak negatif pid grubu vurur.
    try { process.kill(-id, signal || 'SIGKILL'); } catch { process.kill(id, signal || 'SIGKILL'); }
    return true;
  } catch {
    return false;
  }
}

// run — komutu sandbox politikasıyla çalıştırır.
//
// spec: { cmd, args, cwd, root, policy, input }
// Döner: { code, signal, stdout, stderr, timedOut, killed, outBytes, truncated,
//          ms, backend, error? }
function run(spec = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const root = String(spec.root || process.cwd());
    const { ok, errors, policy } = validatePolicy(spec.policy);
    if (!ok) {
      resolve({ code: null, error: `politika geçersiz: ${errors.join('; ')}`, timedOut: false, killed: false, stdout: '', stderr: '', outBytes: 0, truncated: false, ms: 0 });
      return;
    }
    if (!spec.cmd) {
      resolve({ code: null, error: 'komut belirtilmedi', timedOut: false, killed: false, stdout: '', stderr: '', outBytes: 0, truncated: false, ms: 0 });
      return;
    }

    // cwd hapsi: kökün dışına çıkamaz.
    const cwdAbs = path.resolve(root, String(spec.cwd || '.'));
    const inside = cwdAbs === path.resolve(root) || cwdAbs.startsWith(path.resolve(root) + path.sep);
    if (!inside) {
      resolve({ code: null, error: 'cwd kökün dışında', timedOut: false, killed: false, stdout: '', stderr: '', outBytes: 0, truncated: false, ms: 0 });
      return;
    }

    const { env } = buildEnv(spec.env || process.env, policy);
    // Ağ politikası SON KAPI: `allowNetwork:false` iken ağı gerektiren komut
    // çalıştırılmaz (belgelenen kısıt değil, uygulanan kısıt).
    const commandText = String(spec.command || [spec.cmd, ...(Array.isArray(spec.args) ? spec.args : [])].join(' '));
    const net = cmdparse.networkDecision(commandText, { allowNetwork: policy.allowNetwork });
    if (net.effect === 'deny') {
      resolve({
        code: null, denied: true, error: net.reason, network: net.matched,
        timedOut: false, killed: false, stdout: '', stderr: '', outBytes: 0, truncated: false,
        ms: Date.now() - started, backend: detectBackend(),
      });
      return;
    }
    let child;
    try {
      child = spawn(String(spec.cmd), Array.isArray(spec.args) ? spec.args.map(String) : [], {
        cwd: cwdAbs,
        env,
        windowsHide: true,
        // POSIX'te kendi süreç grubu → negatif pid ile ağaç öldürme.
        detached: !IS_WIN,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (e) {
      resolve({ code: null, error: String((e && e.message) || e), timedOut: false, killed: false, stdout: '', stderr: '', outBytes: 0, truncated: false, ms: Date.now() - started });
      return;
    }

    let out = '';
    let err = '';
    let outBytes = 0;
    let truncated = false;
    let timedOut = false;
    let killed = false;
    let settled = false;
    // Job Object ataması spawn'dan hemen sonra başlar (~120 ms). Atama
    // başarısızsa komut yine koşar (fail-open) ama sonuç `job.assigned:false`
    // olarak raporlanır — sessiz düşüş yok.
    let jobInfo = { assigned: false, error: '', pending: IS_WIN, limits: null };
    if (IS_WIN) {
      const limits = winjob.normalizeLimits(spec.jobLimits);
      jobInfo.limits = limits;
      winjob.assign(child.pid, limits).then((r) => {
        jobInfo = { assigned: r.ok === true, error: r.error || '', pending: false, limits };
      }).catch((e) => {
        jobInfo = { assigned: false, error: String((e && e.message) || e), pending: false, limits };
      });
    }

    const cap = policy.maxOutputBytes;

    // take — çıktıyı tavanla biriktirir. Tavan aşılırsa süreç ağacı öldürülür:
    // "çok konuşan" komut belleği şişirmez.
    function take(chunk, which) {
      const s = chunk.toString('utf8');
      const bytes = Buffer.byteLength(s, 'utf8');
      if (outBytes + bytes <= cap) {
        outBytes += bytes;
        if (which === 'err') err += s; else out += s;
        return;
      }
      truncated = true;
      const room = Math.max(0, cap - outBytes);
      if (room > 0) {
        let part = '';
        let acc = 0;
        for (const ch of s) {
          const b = Buffer.byteLength(ch, 'utf8');
          if (acc + b > room) break;
          acc += b;
          part += ch;
        }
        if (which === 'err') err += part; else out += part;
        outBytes += acc;
      }
      if (!killed) {
        killed = true;
        killTree(child.pid);
      }
    }

    child.stdout.on('data', (c) => take(c, 'out'));
    child.stderr.on('data', (c) => take(c, 'err'));

    const timer = setTimeout(() => {
      timedOut = true;
      killed = true;
      killTree(child.pid);
      // Öldürme işe yaramazsa (kilitli süreç) tekil öldürmeyi dene.
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gitti */ } }, policy.killGraceMs);
    }, policy.maxMs);

    try {
      if (spec.input != null) child.stdin.end(String(spec.input));
      else child.stdin.end();
    } catch { /* stdin kapalı */ }

    const finish = (code, signal, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const res = {
        code: Number.isFinite(code) ? code : null,
        signal: signal || null,
        stdout: out,
        stderr: err,
        timedOut,
        killed,
        outBytes,
        truncated,
        ms: Date.now() - started,
        backend: detectBackend(),
        job: jobInfo,
      };
      if (error) res.error = String((error && error.message) || error);
      resolve(res);
    };

    child.on('error', (e) => finish(null, null, e));
    child.on('close', (code, signal) => finish(code, signal, null));
  });
}

module.exports = {
  IS_WIN,
  DEFAULT_POLICY,
  DEFAULT_ENV_ALLOW,
  SECRET_PATTERNS,
  isSecretName,
  validatePolicy,
  buildEnv,
  resolveWritable,
  detectBackend,
  describe,
  killTree,
  run,
};
