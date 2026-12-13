// reMona — çalışma alanı JS eklentileri (ANA SÜREÇ).
//
// Neden: beceriler (SKILL.md) modele salt TALİMAT verir; ajan döngüsü eklenti
// sistemi ise ortama KODLA yeni davranış ekler (özel araçlar, araç kancaları,
// istem katkısı). Bu modül o eksiği kapatır: çalışma alanındaki
// `<ws>/.remona/plugins/*.js` dosyaları ajan koşusuna özel araç ve kanca
// kaydeder — uygulamaya dokunmadan, proje başına.
//
// Eklenti biçimi (CommonJS; ana süreç CJS olduğu için `require` yeterli):
//
//   module.exports = {
//     name: 'notlar',                       // opsiyonel (varsayılan: dosya adı)
//     tools: [{                              // opsiyonel
//       name: 'not_bul',
//       description: 'Notlarda ara.',
//       parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
//       execute: async (args, ctx) => '...', // ctx: {workspace, mode, signal}
//     }],
//     hooks: {                              // hepsi opsiyonel
//       beforeTool: async ({ tool, args, mode }) => ({ args }) | ({ deny: 'neden' }),
//       afterTool: async ({ tool, args, result }) => ({ output: '...' }),
//       prompt: ({ mode }) => '...',        // sistem istemine ek bölüm metni
//     },
//   };
//
// Kurallar:
//   · Eklenti araç adları `^[A-Za-z0-9_-]{1,64}$` olmalı (model uçları katıdır);
//     `mcp__` öneki ve yerleşik adlarla çakışma YASAKTIR (çakışan ad
//     `<eklenti>_<araç>` diye yeniden adlandırılır, hata değil).
//   · Eklenti araçları plan modunda SUNULMAZ (yazabilirler; MCP'deki readOnly
//     kuralının eşi). Kancalar her modda çalışır.
//   · Kanca hatası koşuyu ÖLDÜRMEZ (fail-open + günlük); yalnız `deny` kararı
//     yürütmeyi durdurur. Eklenti yükleme hatası da koşuyu durdurmaz.
//   · `execute` zaman aşımına bağlıdır (varsayılan 60 sn); aşım araç hatası
//     olarak modele döner.
//
// Bu modül Electron'suzdur: tools/plugins-check.mjs doğrudan require eder.
'use strict';

const fs = require('fs');
const path = require('path');
const appdir = require('./appdir');

const PLUGIN_DIR = path.join(appdir.APP_DIR, 'plugins');
const TOOL_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const PLUGIN_NAME_RE = /^[A-Za-z0-9_-]{1,48}$/;
const MCP_PREFIX = 'mcp__';
const DESC_MAX = 2000;
const PROMPT_MAX = 8000;
const DEFAULT_TIMEOUT_MS = 60000;

// Yerleşik adlar: eklenti araçları bunlarla çakışamaz (yeniden adlandırılır).
// Liste agent.js'teki çekirdek + sahip araçlarının ad alanıdır.
const CORE_TOOL_NAMES = new Set([
  'bash', 'read_file', 'write_file', 'edit_file', 'glob', 'grep', 'list_dir',
  'todo', 'skill', 'memory', 'finish', 'subagents', 'web_search', 'web_fetch',
  'read', 'write', 'edit',
]);

function clip(s, max) {
  const t = String(s == null ? '' : s);
  return t.length > max ? t.slice(0, max) : t;
}

function sanitizePluginName(raw, fallback) {
  const t = String(raw == null ? fallback : raw).trim().replace(/[^A-Za-z0-9_-]/g, '_');
  if (!t || !PLUGIN_NAME_RE.test(t)) return String(fallback || 'plugin');
  return t;
}

// marketDisabledNames — eklenti pazarı defterindeki pasif eklenti anahtarları
// (<ws>/.remona/market.json → disabled[]; pazar kurulurken/yalnız mağaza varken
// yazılır). Defter yoksa boş küme: davranış eskisi gibi tam açık.
function marketDisabledNames(workspace) {
  try {
    const raw = JSON.parse(
      fs.readFileSync(path.join(String(workspace || ''), appdir.APP_DIR, 'market.json'), 'utf8'));
    return new Set((Array.isArray(raw.disabled) ? raw.disabled : []).map(String));
  } catch { return new Set(); }
}

// pluginFiles — kök dizindeki *.js dosyaları (sıralı; yükleme sırası kararlı).
// Pazar defterinde pasif listelenen eklentiler yüklenmez (etkinleştirilince döner).
function pluginFiles(workspace) {
  appdir.adoptWorkspace(workspace);
  const dir = path.join(String(workspace || ''), PLUGIN_DIR);
  const disabled = marketDisabledNames(workspace);
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch { return []; }
  return entries
    .filter((e) => e.isFile() && e.name.endsWith('.js') && !disabled.has(e.name.slice(0, -3)))
    .map((e) => path.join(dir, e.name))
    .sort();
}

// loadPluginFile — tek dosyayı require eder (taze: require önbelleği atılır,
// dosya değişince sıradaki koşu yenisini görür). Hata → {error}.
function loadPluginFile(file, log = () => {}) {
  try {
    const resolved = require.resolve(file);
    delete require.cache[resolved];
    const mod = require(resolved);
    return { module: mod && mod.__esModule && mod.default ? mod.default : mod };
  } catch (e) {
    log(`eklenti yüklenemedi (${path.basename(file)}): ${String((e && e.message) || e)}`);
    return { error: String((e && e.message) || e) };
  }
}

function asParameters(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  return { type: 'object', properties: {} };
}

// normalizeTools — ham araç listesini şema + çalıştırıcı kaydına çevirir.
// `taken`: ayrılmış adlar (yerleşikler + önceki eklentiler). Döner:
// {schemas, executors: Map, warnings: []}.
function normalizeTools(pluginName, rawTools, taken) {
  const schemas = [];
  const executors = new Map();
  const warnings = [];
  if (rawTools == null) return { schemas, executors, warnings };
  if (!Array.isArray(rawTools)) {
    warnings.push(`tools dizisi olmalı (atlandı)`);
    return { schemas, executors, warnings };
  }
  for (const t of rawTools) {
    if (!t || typeof t !== 'object') { warnings.push('boş araç kaydı atlandı'); continue; }
    let name = String(t.name || '').trim();
    if (!TOOL_NAME_RE.test(name)) { warnings.push(`geçersiz araç adı atlandı: ${JSON.stringify(name)}`); continue; }
    if (name.startsWith(MCP_PREFIX)) { warnings.push(`ayrılmış öneç: ${name} (atlandı)`); continue; }
    if (typeof t.execute !== 'function') { warnings.push(`${name}: execute işlev değil (atlandı)`); continue; }
    if (taken.has(name) || CORE_TOOL_NAMES.has(name)) {
      const renamed = `${pluginName}_${name}`.slice(0, 64);
      warnings.push(`${name} çakışıyor → ${renamed}`);
      name = renamed;
      if (taken.has(name) || CORE_TOOL_NAMES.has(name)) { warnings.push(`${name} yine çakışıyor (atlandı)`); continue; }
    }
    taken.add(name);
    schemas.push({
      name,
      description: clip(t.description || name, DESC_MAX) || name,
      parameters: asParameters(t.parameters),
    });
    executors.set(name, t.execute);
  }
  return { schemas, executors, warnings };
}

// JS-eklenti kanca adları (K1 taksonomisi — mimari/01 §9 karşılığı). `beforeTool` zaten `args`
// döndürüyor; bu, reMona `updatedInput` sözleşmesinin karşılığıdır. JS kancaları
// lowerCamelCase, bildirimsel (hooks.json) olaylar PascalCase'dir — iki yüzey AYRI
// belgelenir (docs/HOOKLAR.md).
const PLUGIN_JS_HOOKS = [
  'beforeTool', 'afterTool', 'prompt',
  'toolError', 'permissionRequest', 'permissionDenied',
  'sessionStart', 'sessionEnd', 'preCompact', 'postCompact', 'promptSubmit',
];
const PLUGIN_JS_LIFECYCLE = ['sessionStart', 'sessionEnd', 'preCompact', 'postCompact'];

function normalizeHooks(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const k of PLUGIN_JS_HOOKS) {
    if (typeof raw[k] === 'function') out[k] = raw[k];
  }
  return out;
}

const { spawnSync } = require('child_process');

// Yaşam döngüsü olayları. İki kaynak birleştirildi:
//   · Messages belgelediği 9 olay (plugin-dev/skills/plugin-structure/SKILL.md):
//     PreToolUse, PostToolUse, Stop, SubagentStop, SessionStart, SessionEnd,
//     UserPromptSubmit, PreCompact, Notification.
//   · reMona'ya özgü 2 olay: PreInvocation/PostInvocation (koşu başı/sonu) —
//     Messages karşılığı yok, silinmez.
// Kesişim 4, toplam 11 olay. `Notification` BİLEREK DIŞARIDA: renderer bildirim
// yönetiyor, üstelik kancaya gitmeyen bir kanal olurdu — bildirim üretmek için
// kanca çalıştırmak gürültü.
const HOOK_EVENTS = [
  'SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreCompact', 'PostCompact',
  'PreInvocation', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure',
  'PermissionRequest', 'PostInvocation', 'Stop', 'SubagentStop',
];

// Bu modülün ürettiği kanıt sözleşmesi: HOOK_EVENTS'in Messages ile kesişen kümesi.
// Üçüncü taraf hook betikleri olay adını bu listeden arar; liste küçülürse
// onların eşlemesi sessizce bozulur. tools/plugins-check.mjs bunu iddia olarak
// doğrular.
const ANTHROPIC_HOOK_EVENTS = [
  'PreToolUse', 'PostToolUse', 'Stop', 'SubagentStop', 'SessionStart',
  'SessionEnd', 'UserPromptSubmit', 'PreCompact',
];

// hookEnv — bildirimsel kanca alt süreçlerine verilen ortam. reMona üç
// değişken tanımlar (plugin-dev/SKILL.md): $REMONA_PROJECT_DIR,
// Hook süreçlerine yalnızca güvenli REMONA_* ortam değişkenleri aktarılır:
//   · REMONA_PROJECT_DIR → çalışma alanı kökü (kancanın `cwd`'si ile aynı).
//   · REMONA_PLUGIN_ROOT → hooks.json'in bulunduğu dizin (`.remona` ya da `.agents`).
function hookEnv(workspace, pluginRoot) {
  const root = String(workspace || '');
  const env = { ...process.env };
  env.REMONA_PROJECT_DIR = root;
  if (pluginRoot) {
    env.REMONA_PLUGIN_ROOT = String(pluginRoot);
  }
  return env;
}

// hookInput — kancaya stdin'e yazılacak girdi. İKİ SÖZLEŞMENİN BİRLEŞİMİ:
// yerel alan adlarımız (event/tool/args/result/mode/workspace) + standart hook
// stdin alanları (hook_event_name/session_id/cwd/permission_mode/tool_name/
// tool_input/tool_response/user_prompt/reason).
function hookInput(event, payload, workspace) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const mode = String(p.mode == null ? '' : p.mode);
  const input = {
    // --- eski sözleşme (reMona) ---
    event,
    tool: p.tool,
    args: p.args,
    result: p.result,
    mode,
    workspace: String(workspace || ''),
    // --- Messages sözleşmesi ---
    hook_event_name: event,
    session_id: String(p.session_id == null ? (p.chat_id == null ? '' : p.chat_id) : p.session_id),
    cwd: String(workspace || ''),
    permission_mode: mode,
    plugin_root: String(p.plugin_root == null ? '' : p.plugin_root),
  };
  if (p.tool != null) input.tool_name = String(p.tool);
  if (p.args != null) input.tool_input = p.args;
  if (p.result != null) input.tool_response = p.result;
  if (p.user_prompt != null) input.user_prompt = String(p.user_prompt);
  if (p.reason != null) input.reason = String(p.reason);
  if (p.transcript_path != null) input.transcript_path = String(p.transcript_path);
  if (p.source != null) input.source = String(p.source);
  if (p.custom_instructions != null) input.custom_instructions = String(p.custom_instructions);
  return input;
}

function readHooksJsonFiles(workspace) {
  if (!workspace) return [];
  const candidates = [
    path.join(String(workspace), appdir.APP_DIR, 'hooks.json'),
    path.join(String(workspace), '.agents', 'hooks.json'),
  ];
  const out = [];
  for (const file of candidates) {
    try {
      if (!fs.statSync(file).isFile()) continue;
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      const map = (raw && typeof raw.hooks === 'object' && !Array.isArray(raw.hooks)) ? raw.hooks : raw;
      if (map && typeof map === 'object') out.push({ file, map });
    } catch { /* bozuk ya da eksik hooks.json atlanır */ }
  }
  return out;
}

function matchHookTool(matcher, toolName) {
  if (!matcher || matcher === '*') return true;
  try {
    return new RegExp('^(?:' + String(matcher) + ')$', 'i').test(String(toolName || ''));
  } catch {
    return String(matcher).toLowerCase() === String(toolName || '').toLowerCase();
  }
}

function execDeclarativeCommand(cmd, stdinObj, workspace, timeoutSec = 15, pluginRoot = '') {
  const input = JSON.stringify(stdinObj || {});
  const timeout = Math.min(120, Math.max(1, Number(timeoutSec) || 15)) * 1000;
  const r = spawnSync(cmd, {
    cwd: String(workspace || process.cwd()),
    shell: true,
    input,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
    maxBuffer: 2 * 1024 * 1024,
    // Kanca betikleri $REMONA_PROJECT_DIR / $REMONA_PLUGIN_ROOT bekliyor; süreç
    // bunları görmezse "kök nerede" diye tahmin yürütmek zorunda kalıyor.
    env: hookEnv(workspace, pluginRoot),
  });
  const stdout = String(r.stdout || '').trim();
  const stderr = String(r.stderr || '').trim();
  let parsed = null;
  if (stdout.startsWith('{') && stdout.endsWith('}')) {
    try { parsed = JSON.parse(stdout); } catch { parsed = null; }
  }
  return { status: r.status, stdout, stderr, parsed, error: r.error };
}

function loadDeclarativeHooks(workspace, log = () => {}) {
  const before = [];
  const after = [];
  const lifecycle = new Map();
  for (const ev of HOOK_EVENTS) lifecycle.set(ev, []);

  for (const { file, map } of readHooksJsonFiles(workspace)) {
    const pluginRoot = path.dirname(file);
    const label = path.basename(pluginRoot) + '/hooks.json';
    for (const ev of HOOK_EVENTS) {
      const list = Array.isArray(map[ev]) ? map[ev] : [];
      for (const item of list) {
        const entries = Array.isArray(item && item.hooks) ? item.hooks : [item];
        const matcher = item && item.matcher ? String(item.matcher) : '*';
        for (const h of entries) {
          if (!h || typeof h !== 'object') continue;
          const command = String(h.command || '').trim();
          if (!command) continue;
          const timeout = Number(h.timeout) || 15;
          lifecycle.get(ev).push({ label, matcher, command, timeout, pluginRoot });
          if (ev === 'PreToolUse') {
            before.push({
              plugin: label,
              fn: async ({ tool, args, mode }) => {
                if (!matchHookTool(matcher, tool)) return {};
                const r = execDeclarativeCommand(command,
                  hookInput('PreToolUse', { tool, args, mode, plugin_root: pluginRoot }, workspace),
                  workspace, timeout, pluginRoot);
                if (r.status === 2) {
                  return { deny: r.stderr || r.stdout || 'PreToolUse kancası çağrıyı engelledi (kod 2)' };
                }
                if (r.parsed) {
                  if (r.parsed.decision === 'deny' || typeof r.parsed.deny === 'string') {
                    return { deny: String(r.parsed.reason || r.parsed.deny || 'PreToolUse kancası reddetti') };
                  }
                  const nextArgs = r.parsed.overwrite || r.parsed.args || (r.parsed.hookSpecificOutput && r.parsed.hookSpecificOutput.updatedInput);
                  if (nextArgs && typeof nextArgs === 'object') return { args: nextArgs };
                }
                return {};
              },
            });
          } else if (ev === 'PostToolUse') {
            after.push({
              plugin: label,
              fn: async ({ tool, args, result, mode }) => {
                if (!matchHookTool(matcher, tool)) return {};
                const r = execDeclarativeCommand(command,
                  hookInput('PostToolUse', { tool, args, result, mode, plugin_root: pluginRoot }, workspace),
                  workspace, timeout, pluginRoot);
                if (r.parsed) {
                  if (typeof r.parsed.output === 'string') return { output: r.parsed.output };
                  if (typeof r.parsed.additionalContext === 'string' && r.parsed.additionalContext.trim()) {
                    return { output: String((result && result.output) || '') + '\n' + r.parsed.additionalContext.trim() };
                  }
                }
                return {};
              },
            });
          }
        }
      }
    }
    log(`bildirimsel kancalar yüklendi: ${label}`);
  }
  return { before, after, lifecycle };
}

// hookOutputText — kancanın stdout'undan isteme/bağlama eklenacak metni çıkarır.
// Düz metin doğrudan kullanılır; JSON döndüren kanca için `additionalContext`
// (reMona: `hookSpecificOutput.additionalContext`) okunur. Ham JSON'un
// isteme gömülmesi modele anlamsız bir çöp verir.
function hookOutputText(parsed, stdout) {
  if (parsed && typeof parsed === 'object') {
    const direct = typeof parsed.additionalContext === 'string' ? parsed.additionalContext : '';
    const hso = parsed.hookSpecificOutput && typeof parsed.hookSpecificOutput === 'object'
      ? parsed.hookSpecificOutput : null;
    const nested = hso && typeof hso.additionalContext === 'string' ? hso.additionalContext : '';
    const text = (direct || nested).trim();
    if (text) return text;
  }
  return String(stdout || '').trim();
}

function runLifecycleHook(workspace, eventName, payload = {}, { log = () => {} } = {}) {
  const decl = loadDeclarativeHooks(workspace, log);
  const list = decl.lifecycle.get(String(eventName || '')) || [];
  const outputs = [];
  for (const h of list) {
    try {
      const input = hookInput(eventName, { ...payload, plugin_root: h.pluginRoot }, workspace);
      const r = execDeclarativeCommand(h.command, input, workspace, h.timeout, h.pluginRoot);
      const text = hookOutputText(r.parsed, r.stdout);
      if (text) outputs.push(text);
    } catch (e) {
      log(`yaşam döngüsü kancası hatası (${eventName}): ${String((e && e.message) || e)}`);
    }
  }
  return outputs;
}

// runPromptSubmitHook — UserPromptSubmit olayı. Diğer yaşam döngüsü olaylarından
// FARKLI bir sözleşmesi vardır: çıktısı isteme EKLENİR, hatta durdurabilir.
//
// Dönüş: {context, blocked}
//   · context — isteme eklenecek metin (birden çok kancada birleştirilir).
//   · blocked — istem gönderilmemeli; kancanın gerekçesi (exit 2 veya
//     `decision: "block"`). Çağıran prompt'u modele hiç yollamadan kullanıcıya
//     göstermelidir.
//
// Bu fonksiyon bilinçli olarak agent.js'ten bağımsızdır: prompt akışı orada
// yaşıyor ve bu modül yalnız kancayı çalıştırır / kararı döndürür.
function runPromptSubmitHook(workspace, payload = {}, { log = () => {} } = {}) {
  let decl;
  try { decl = loadDeclarativeHooks(workspace, log); } catch { return { context: '', blocked: '' }; }
  const list = decl.lifecycle.get('UserPromptSubmit') || [];
  const parts = [];
  let blocked = '';
  for (const h of list) {
    try {
      const input = hookInput('UserPromptSubmit', { ...payload, plugin_root: h.pluginRoot }, workspace);
      const r = execDeclarativeCommand(h.command, input, workspace, h.timeout, h.pluginRoot);
      if (r.status === 2) {
        blocked = r.stderr || r.stdout || 'UserPromptSubmit kancası istemi engelledi (kod 2)';
        continue;
      }
      if (r.parsed && typeof r.parsed === 'object') {
        if (r.parsed.decision === 'block' || r.parsed.decision === 'deny' || typeof r.parsed.block === 'string') {
          blocked = String(r.parsed.reason || r.parsed.block || 'UserPromptSubmit kancası reddetti');
          continue;
        }
      }
      const text = hookOutputText(r.parsed, r.stdout);
      if (text) parts.push(text);
    } catch (e) {
      log(`UserPromptSubmit kancası hatası: ${String((e && e.message) || e)}`);
    }
  }
  return { context: parts.join('\n').trim(), blocked };
}

// loadPlugins — çalışma alanındaki tüm eklentiler. Döner:
// {plugins: [{name, file, schemas, prompt}], errors: [{file, message}],
//  bundle: {toolsByName: Map(ad → {execute, plugin}), hooks: [{plugin, fn}...], prompts: [{plugin, fn}]}}.
// `reserved`: çağıranın ayrılmış saydığı ek adlar (şema süzgeciyle aynı kaynak).
function loadPlugins(workspace, { reserved = [], log = () => {} } = {}) {
  const plugins = [];
  const errors = [];
  const taken = new Set([...CORE_TOOL_NAMES, ...reserved]);
  const toolsByName = new Map();
  const beforeHooks = [];
  const afterHooks = [];
  const promptHooks = [];
  const toolErrorHooks = [];
  const permissionHooks = [];
  const deniedHooks = [];
  const submitHooks = [];
  const jsLifecycle = new Map(PLUGIN_JS_LIFECYCLE.map((k) => [k, []]));
  for (const file of pluginFiles(workspace)) {
    const base = path.basename(file, '.js');
    const loaded = loadPluginFile(file, log);
    if (loaded.error) { errors.push({ file, message: loaded.error }); continue; }
    const mod = loaded.module;
    if (!mod || typeof mod !== 'object') { errors.push({ file, message: 'dışa aktarım nesne değil' }); continue; }
    const name = sanitizePluginName(mod.name, base);
    const { schemas, executors, warnings } = normalizeTools(name, mod.tools, taken);
    for (const w of warnings) errors.push({ file, message: w });
    const hooks = normalizeHooks(mod.hooks);
    for (const s of schemas) toolsByName.set(s.name, { execute: executors.get(s.name), plugin: name });
    if (hooks.beforeTool) beforeHooks.push({ plugin: name, fn: hooks.beforeTool });
    if (hooks.afterTool) afterHooks.push({ plugin: name, fn: hooks.afterTool });
    if (hooks.prompt) promptHooks.push({ plugin: name, fn: hooks.prompt });
    if (hooks.toolError) toolErrorHooks.push({ plugin: name, fn: hooks.toolError });
    if (hooks.permissionRequest) permissionHooks.push({ plugin: name, fn: hooks.permissionRequest });
    if (hooks.permissionDenied) deniedHooks.push({ plugin: name, fn: hooks.permissionDenied });
    if (hooks.promptSubmit) submitHooks.push({ plugin: name, fn: hooks.promptSubmit });
    for (const ev of PLUGIN_JS_LIFECYCLE) {
      if (hooks[ev]) jsLifecycle.get(ev).push({ plugin: name, fn: hooks[ev] });
    }
    plugins.push({ name, file, schemas, prompt: !!hooks.prompt });
    log(`eklenti yüklendi: ${name} (${schemas.length} araç${hooks.prompt ? ', istem katkısı' : ''})`);
  }
  const decl = loadDeclarativeHooks(workspace, log);
  beforeHooks.push(...decl.before);
  afterHooks.push(...decl.after);
  return {
    plugins, errors,
    bundle: {
      toolsByName, beforeHooks, afterHooks, promptHooks,
      toolErrorHooks, permissionHooks, deniedHooks, submitHooks,
      lifecycle: decl.lifecycle, jsLifecycle,
    },
  };
}

function emptyBundle() {
  return {
    toolsByName: new Map(), beforeHooks: [], afterHooks: [], promptHooks: [],
    toolErrorHooks: [], permissionHooks: [], deniedHooks: [], submitHooks: [],
    lifecycle: new Map(), jsLifecycle: new Map(PLUGIN_JS_LIFECYCLE.map((k) => [k, []])),
  };
}

function isPluginTool(bundle, name) {
  return !!(bundle && bundle.toolsByName && bundle.toolsByName.has(String(name || '')));
}

// toolSchemas — koşuya sunulacak eklenti şemaları. Plan modunda BOŞ:
// eklenti araçları dış dünyaya yazabilir (MCP readOnly kuralının eşi).
function toolSchemas(workspace, mode, opts = {}) {
  if (mode === 'plan') return [];
  const { bundle } = loadPlugins(workspace, { log: opts.log || (() => {}) });
  return [...bundle.toolsByName.keys()].map((name) => {
    const entry = bundle.toolsByName.get(name);
    return { name, _plugin: entry.plugin };
  });
}

// promptBlock — sistem istemine `# Workspace plugins` bölümü. Araç açıklamaları
// şemalardan gelir (model imza + açıklama görür); kanca katkıları peşine eklenir.
function promptBlock(bundle, schemas, { mode = '', workspace = '', log = () => {} } = {}) {
  if (!bundle) return '';
  const lines = [];
  for (const s of Array.isArray(schemas) ? schemas : []) {
    const entry = bundle.toolsByName.get(s.name);
    const desc = String(s.description || s.name).split('\n')[0].slice(0, 300);
    lines.push(`- ${s.name} (eklenti: ${entry ? entry.plugin : '?'}) — ${desc}`);
  }
  const notes = [];
  for (const { plugin, fn } of bundle.promptHooks) {
    try {
      const text = fn({ mode, workspace });
      const t = text && typeof text.then === 'function' ? null : String(text == null ? '' : text).trim();
      // Eşzamansız prompt kancası desteklenmez (istem koşu başında kurulur):
      // Promise döndüren katkı yok sayılır.
      if (t) notes.push(`[${plugin}] ${clip(t, PROMPT_MAX)}`);
    } catch (e) {
      log(`eklenti istem kancası düştü (${plugin}): ${String((e && e.message) || e)}`);
    }
  }
  if (!lines.length && !notes.length) return '';
  return [
    '# Workspace plugins',
    '',
    'Extra tools from workspace plugins (`.remona/plugins/*.js`, project code — same trust as the project itself).',
    ...lines,
    ...notes.map((n) => '\n' + n),
  ].join('\n');
}

function coerceOutput(value) {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  if (typeof value === 'object') {
    for (const k of ['output', 'content', 'text', 'result']) {
      if (typeof value[k] === 'string') return value[k];
    }
    try { return JSON.stringify(value); } catch { return String(value); }
  }
  return String(value);
}

// runTool — eklenti aracını yürütür. HER ZAMAN {display, output, isError}:
// eklenti hatası/zaman aşımı modelin görebileceği metne dönüşür, koşu ölmez.
async function runTool(bundle, name, args, { workspace = '', mode = '', signal = null, timeoutMs = DEFAULT_TIMEOUT_MS, log = () => {} } = {}) {
  const key = String(name || '');
  const entry = bundle && bundle.toolsByName ? bundle.toolsByName.get(key) : null;
  if (!entry) return { display: `eklenti · ${key} yok`, output: `eklenti aracı bulunamadı: ${key}`, isError: true };
  const a = args && typeof args === 'object' ? args : {};
  const ctx = { workspace, mode, signal, plugin: entry.plugin };
  let timer = null;
  try {
    const call = Promise.resolve().then(() => entry.execute(a, ctx));
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`zaman aşımı (${Math.round(timeoutMs / 1000)} sn)`)), timeoutMs);
    });
    const value = await Promise.race([call, timeout]);
    return { display: `eklenti · ${entry.plugin}/${key}`, output: coerceOutput(value), isError: false };
  } catch (e) {
    if (signal && signal.aborted) return { display: `eklenti · ${key} durdu`, output: 'koşu durduruldu', isError: true };
    return { display: `eklenti · ${key} hata`, output: `eklenti aracı hatası (${entry.plugin}/${key}): ${String((e && e.message) || e)}`, isError: true };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// runBeforeHooks — her araç çağrısından önce. Döner: {denied} | {args}.
// Kanca hatası fail-open: yok sayılır (günlükle), koşu sürer.
async function runBeforeHooks(bundle, { tool, args, mode = '', workspace = '', log = () => {} } = {}) {
  let current = args;
  for (const { plugin, fn } of (bundle && bundle.beforeHooks) || []) {
    let verdict = null;
    try {
      verdict = await fn({ tool, args: current, mode, workspace, plugin });
    } catch (e) {
      log(`eklenti kancası düştü (${plugin}/beforeTool): ${String((e && e.message) || e)}`);
      continue;
    }
    if (!verdict || typeof verdict !== 'object') continue;
    if (typeof verdict.deny === 'string' && verdict.deny.trim()) {
      return { denied: `${plugin}: ${verdict.deny.trim()}` };
    }
    if (verdict.args && typeof verdict.args === 'object') current = verdict.args;
  }
  return { args: current };
}

// runAfterHooks — her araç çağrısından sonra. `{output}` döndüren kanca
// çıktıyı değiştirir (ilk yazan kazanır); hata fail-open.
async function runAfterHooks(bundle, { tool, args, result, mode = '', workspace = '', log = () => {} } = {}) {
  let current = result;
  for (const { plugin, fn } of (bundle && bundle.afterHooks) || []) {
    let verdict = null;
    try {
      verdict = await fn({ tool, args, result: current, mode, workspace, plugin });
    } catch (e) {
      log(`eklenti kancası düştü (${plugin}/afterTool): ${String((e && e.message) || e)}`);
      continue;
    }
    if (verdict && typeof verdict === 'object' && typeof verdict.output === 'string') {
      current = { ...current, output: verdict.output };
    }
  }
  return current;
}

// ── K1 kanca çalıştırıcılar (JS eklenti yüzeyi) ───────────────────────────
// Sözleşme ortak: kanca hatası fail-open (yok sayılır, günlükte görünür);
// yalnız `deny` kararı akışı durdurur. Karar biçimleri: düz string
// 'deny'|'ask'|'allow', ya da {deny: 'neden'} / {verdict|decision, reason}.

// runPermissionHooks — izin motoru soru sormak ÜZEREYKEN çalışır (01 §9.5
// PermissionRequest eşi). Tek büyük harf KURALI: 'deny' her koşulda durdurur;
// 'ask' soruları zorlar; 'allow' yalnız SOFT isteği kapatıcı olarak İSTEK
// döndürür — uygulama tarafı (agent.js), hassas dosya / guardian / kabuk
// kapısı sorusunu asla kapatmaz. Döner: {verdict, reject|reason}.
async function runPermissionHooks(bundle, { tool, args, mode = '', workspace = '', reason = '', log = () => {} } = {}) {
  let denyReason = '';
  let wantsAsk = false;
  let sawAllow = false;
  for (const { plugin, fn } of (bundle && bundle.permissionHooks) || []) {
    let verdict = null;
    try {
      verdict = await fn({ tool, args, mode, workspace, plugin, reason });
    } catch (e) {
      log(`eklenti kancası düştü (${plugin}/permissionRequest): ${String((e && e.message) || e)}`);
      continue;
    }
    let eff = '';
    let why = '';
    if (typeof verdict === 'string') { eff = verdict.trim().toLowerCase(); }
    else if (verdict && typeof verdict === 'object') {
      const keys = ['verdict', 'decision', 'behavior'];
      for (const k of keys) {
        if (typeof verdict[k] === 'string') { eff = verdict[k].trim().toLowerCase(); break; }
      }
      if (typeof verdict.deny === 'string') { eff = 'deny'; why = verdict.deny; }
      if (typeof verdict.reason === 'string') why = verdict.reason;
    }
    if (eff === 'deny' && !denyReason) {
      denyReason = `${plugin}: ${why || 'izin isteme kancası reddetti'}`;
    } else if (eff === 'ask') {
      wantsAsk = true;
    } else if (eff === 'allow') {
      sawAllow = true;
    }
  }
  if (denyReason) return { verdict: 'deny', reason: denyReason };
  if (wantsAsk) return { verdict: 'ask', reason: '' };
  if (sawAllow) return { verdict: 'allow', reason: '' };
  return { verdict: '', reason: '' };
}

// runDeniedHooks — çağrı ZATEN reddedildikten sonraki bildirim
// (permissionDenied). Karar uygulanamaz; engelleyemez.
async function runDeniedHooks(bundle, { tool, args, mode = '', workspace = '', reason = '', log = () => {} } = {}) {
  for (const { plugin, fn } of (bundle && bundle.deniedHooks) || []) {
    try {
      await fn({ tool, args, mode, workspace, plugin, reason });
    } catch (e) {
      log(`eklenti kancası düştü (${plugin}/permissionDenied): ${String((e && e.message) || e)}`);
    }
  }
}

// runErrorHooks — hatalı araç sonucunda (toolError). {output} dönen kanca
// hatanın EKRANDA görülen metnini düzgünleştirir (ilk yazan kazanır);
// hata sonucu genel yapısına dokunulmaz, isError değişmez.
async function runErrorHooks(bundle, { tool, args, result, mode = '', workspace = '', log = () => {} } = {}) {
  let current = result;
  for (const { plugin, fn } of (bundle && bundle.toolErrorHooks) || []) {
    let verdict = null;
    try {
      verdict = await fn({ tool, args, result: current, mode, workspace, plugin });
    } catch (e) {
      log(`eklenti kancası düştü (${plugin}/toolError): ${String((e && e.message) || e)}`);
      continue;
    }
    if (verdict && typeof verdict === 'object' && typeof verdict.output === 'string') {
      current = { ...current, output: verdict.output };
    }
  }
  return current;
}

// runJsLifecycle — JS eklesi yaşam döngüsü kancaları (sessionStart,
// sessionEnd, preCompact, postCompact). Çıktılar ek bağlam metnidir;
// kanca bağlamı DEĞİŞTİREMEZ (pre/postCompact özeti salt-okunur görür).
function runJsLifecycle(bundle, event, payload = {}, { log = () => {} } = {}) {
  const list = (bundle && bundle.jsLifecycle && bundle.jsLifecycle.get(String(event || ''))) || [];
  const outs = [];
  for (const { plugin, fn } of list) {
    try {
      const text = fn({ ...payload, plugin });
      if (text && typeof text.then === 'function') {
        log(`eklenti kancası eşzamansız döndü (${plugin}/${event}) — yok sayıldı`);
        continue;
      }
      const t = String(text == null ? '' : text).trim();
      if (t) outs.push(`[${plugin}] ${clip(t, PROMPT_MAX)}`);
    } catch (e) {
      log(`eklenti kancası düştü (${plugin}/${event}): ${String((e && e.message) || e)}`);
    }
  }
  return outs;
}

// runJsSubmitHooks — JS eklentisi UserPromptSubmit kancası: bağlam EKLER,
// `deny` istem gönderimini DURDURUR. Sözleşme bildirimsel kancayla aynıdır.
async function runJsSubmitHooks(bundle, { prompt, user_prompt, mode = '', workspace = '', source = '', log = () => {} } = {}) {
  const up = String(prompt == null ? user_prompt : prompt);
  const parts = [];
  let blocked = '';
  for (const { plugin, fn } of (bundle && bundle.submitHooks) || []) {
    let verdict = null;
    try {
      verdict = await fn({ user_prompt: up, prompt: up, mode, workspace, plugin, source });
    } catch (e) {
      log(`eklenti kancası düştü (${plugin}/promptSubmit): ${String((e && e.message) || e)}`);
      continue;
    }
    if (typeof verdict === 'string') {
      if (verdict.trim()) parts.push(`[${plugin}] ${clip(verdict.trim(), PROMPT_MAX)}`);
      continue;
    }
    if (!verdict || typeof verdict !== 'object') continue;
    if (typeof verdict.deny === 'string' && verdict.deny.trim()) {
      blocked = `${plugin}: ${verdict.deny.trim()}`;
      continue;
    }
    const text = String(verdict.context == null ? '' : verdict.context).trim();
    if (text) parts.push(`[${plugin}] ${clip(text, PROMPT_MAX)}`);
  }
  return { context: parts.join('\n').trim(), blocked };
}

// hasJsHook — çağıranın kapıyı koşmadan önce sorması için: bu olayda.
function hasJsHook(bundle, kind) {
  const k = String(kind || '');
  if (!bundle) return false;
  if (PLUGIN_JS_LIFECYCLE.includes(k)) return ((bundle.jsLifecycle && bundle.jsLifecycle.get(k)) || []).length > 0;
  const byKind = {
    toolError: 'toolErrorHooks', permissionRequest: 'permissionHooks',
    permissionDenied: 'deniedHooks', promptSubmit: 'submitHooks',
    beforeTool: 'beforeHooks', afterTool: 'afterHooks', prompt: 'promptHooks',
  };
  const key = byKind[k];
  return key ? (bundle[key] || []).length > 0 : false;
}

// runLifecycleVerdict — bildirimsel olayların KARAR verdikleri ikisi için
// (exit 2 ya da `decision: deny|block` → blocked; ek bağlam çıktıları ayrıca
// toplanır). agent.js, PermissionRequest kararında bunu kullanır.
function runLifecycleVerdict(workspace, eventName, payload = {}, { log = () => {} } = {}) {
  const decl = loadDeclarativeHooks(workspace, log);
  const list = decl.lifecycle.get(String(eventName || '')) || [];
  const outputs = [];
  let blocked = '';
  for (const h of list) {
    try {
      const input = hookInput(eventName, { ...payload, plugin_root: h.pluginRoot }, workspace);
      const r = execDeclarativeCommand(h.command, input, workspace, h.timeout, h.pluginRoot);
      if (r.status === 2) {
        blocked = blocked || (r.stderr || r.stdout || `${eventName} kancası kararı engelledi (kod 2)`);
        continue;
      }
      if (r.parsed && typeof r.parsed === 'object'
        && ((r.parsed.decision === 'deny' || r.parsed.decision === 'block') || typeof r.parsed.deny === 'string')) {
        blocked = blocked || String(r.parsed.reason || r.parsed.deny || `${eventName} kancası engelledi`);
        continue;
      }
      const text = hookOutputText(r.parsed, r.stdout);
      if (text) outputs.push(text);
    } catch (e) {
      log(`bildirimsel kanca hatası (${eventName}): ${String((e && e.message) || e)}`);
    }
  }
  return { outputs, blocked };
}

module.exports = {
  PLUGIN_DIR,
  DEFAULT_TIMEOUT_MS,
  HOOK_EVENTS,
  ANTHROPIC_HOOK_EVENTS,
  hookEnv,
  hookInput,
  loadPlugins,
  loadDeclarativeHooks,
  runLifecycleHook,
  runPromptSubmitHook,
  emptyBundle,
  isPluginTool,
  toolSchemas,
  promptBlock,
  runTool,
  runBeforeHooks,
  runAfterHooks,
  runPermissionHooks,
  runDeniedHooks,
  runErrorHooks,
  runJsLifecycle,
  runJsSubmitHooks,
  hasJsHook,
  runLifecycleVerdict,
  PLUGIN_JS_HOOKS,
};
