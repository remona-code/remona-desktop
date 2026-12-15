// reMona — alt ajan KATALOĞU (ANA SÜREÇ, saf katman).
//
// ajan döngüsü `subagent` aracında devredilen iş serbest metin değil, ADI OLAN
// bir tipe gider: katalogda tanımlı alt ajan profili (açıklama + ek yönerge +
// izin tavanı + model). Bu modül aynı fikri ürünün KENDİ izin modeline oturtur:
//
//   · mode  — profilin izin TAVANI (plan < build < full). Profil izin
//             KAZANDIRMAZ, yalnız DARALTIR: üstün modu her zaman üst sınırdır
//             (modelin/alt ajanın kendi yetkisini yükseltmesi imkânsız kalır).
//   · model — profil için model geçersiz kılması (ör. keşif için ucuz model).
//   · gövde — profilin ek yönerge metni; görev metninin BAŞINA eklenir.
//
// KÖKLER (öncelik sırası): yerleşik profiller → <çalışma alanı>/.remona/agents
// → ~/.remona/agents. Dosya biçimi beceri paketleriyle (providers/skills.js,
// SKILL.md) AYNIDIR: YAML benzeri ön yüz + gövde.
//
//   ---
//   description: Salt-okur keşif ajanı
//   mode: plan
//   model: gpt-5-mini
//   hidden: true
//   ---
//   Yalnız oku ve araştır. Hiçbir dosyayı değiştirme.
//
// Bozuk dosya koşuyu BOZMAZ (beceri kitaplığındaki kuralın eşi): okunamayan
// dosya ve tanınmayan alan sessizce atlanır; ne adı ne gövdesi olan dosya
// katalogda yer kaplamaz. Aynı ad (büyük/küçük harf duyarsız) bir kez alınır:
// ÖNCE gelen kök kazanır (profil, yerleşiği ezebilir — kullanıcı kararı).
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const appdir = require('./appdir');
const skills = require('./skills');
// Adlandırılmış izin profili kırpması (B04): kural tek kaynakta
// (providers/perm-profiles.js) yaşar; burada yalnız alt ajan kapısıdır.
const permProfiles = require('./perm-profiles');

// İzin tavanı karşılaştırması (agent.js ve renderer aynı sırayı kullanır).
const MODE_RANK = { plan: 0, build: 1, full: 2 };

// Tek profil dosyası için okuma tavanı ve yönerge gövdesi tavanı.
const AGENT_FILE_MAX_BYTES = 256 * 1024;
const PROFILE_BODY_BUDGET = 8000;
// Araç açıklamasına giren katalog bölümünün karakter tavanı.
const CATALOG_BUDGET = 4000;
// Katalog satırında açıklama tavanı. Eklenti ajanları uzun İngilizce tanımlar
// taşır (visual-judge ~1,5k); kırpılmazsa TEK satır bütün bütçeyi yer ve diğer
// ajanlar katalogdan düşer.
const CATALOG_DESC_MAX = 180;

// reMona/ajan ajan ön yüzü `tools: [Read, Bash]`, `readOnly: true` taşır.
// reMona'da araç listesi ayrı bir yetki katmanı değildir; bu alanlar YALNIZ
// izin tavanını `plan`a indirmek için okunur. `bash` plan modunda salt-okur
// komut kapısından geçer; computer/browser gibi eyleyen araçlar salt-okur
// SAYILMAZ (liste dışında kalır → tavan devralınır).
const READ_ONLY_TOOL_NAMES = new Set([
  'read', 'read_file', 'glob', 'grep', 'ls', 'list_dir',
  'webfetch', 'web_fetch', 'websearch', 'web_search',
  'todo', 'todowrite', 'todoread', 'skill', 'memory', 'question', 'plan', 'mcp',
  'bash',
]);

// reMona ajan dosyası araç adları (Read/Write/Bash…) reMona araç adlarına
// çevrilir. Tanınmayan ad düşer: profilin `tools` listesi yürütücüde GERÇEK
// süzgeçtir (agent.js → toolNamesForMode), yanlış adla araç açmak olmaz.
const TOOL_ALIASES = {
  read: 'read_file',
  'read-file': 'read_file',
  read_file: 'read_file',
  write: 'write_file',
  'write-file': 'write_file',
  write_file: 'write_file',
  edit: 'edit_file',
  multiedit: 'edit_file',
  'multi-edit': 'edit_file',
  notebookedit: 'edit_file',
  edit_file: 'edit_file',
  glob: 'glob',
  grep: 'grep',
  ls: 'list_dir',
  list: 'list_dir',
  list_dir: 'list_dir',
  bash: 'bash',
  shell: 'bash',
  terminal: 'bash',
  bashoutput: 'bash',
  killbash: 'bash',
  webfetch: 'web_fetch',
  'web-fetch': 'web_fetch',
  web_fetch: 'web_fetch',
  websearch: 'web_search',
  'web-search': 'web_search',
  web_search: 'web_search',
  todo: 'todo',
  todowrite: 'todo',
  todoread: 'todo',
  task: 'subagents',
  agent: 'subagents',
  subagents: 'subagents',
  skill: 'skill',
  memory: 'memory',
  question: 'question',
  askuserquestion: 'question',
  browser: 'browser',
  computer: 'computer',
  mcp: 'mcp_tools',
  mcp_tools: 'mcp_tools',
  diagnostics: 'diagnostics',
  generate_image: 'generate_image',
  image: 'generate_image',
  diagram: 'diagram',
  design_preview: 'design_preview',
  finish: 'finish',
  exitplanmode: 'finish',
};

// Renk adları reMona ajan formuyla aynıdır (satır avatarının noktası).
const AGENT_COLORS = ['blue', 'cyan', 'green', 'orange', 'pink', 'purple', 'red', 'yellow'];

// mapToolName — tek araç adını reMona adına çevirir; `mcp__…` olduğu gibi
// kalır (somut MCP aracı seçilebilir), bilinmeyen ad null döner.
function mapToolName(raw) {
  const s = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!s) return null;
  if (s.startsWith('mcp__')) return s;
  return TOOL_ALIASES[s] || null;
}

// mapToolNames — profil `tools` listesini yürütücünün anlayacağı kümeye
// çevirir. `mcp` seçildiyse tüm MCP araçları kastedilir (mcp_tools'a genişler).
function mapToolNames(raw) {
  const out = [];
  for (const t of parseToolList(raw)) {
    const name = mapToolName(t);
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

// Yerleşik profiller: katalog boş kalmasın diye vardır. Kullanıcı aynı adla
// kendi dosyasını koyarsa o kazanır (aşağıda `seen` süzgeci).
const BUILTIN_PROFILES = [
  {
    id: 'general',
    description: 'Genel amaçlı alt ajan: verilen görevi bağımsız tamamlar (üstün izin modunu devralır).',
    mode: '',
    model: '',
    effort: '',
    hidden: false,
    source: 'builtin',
    instructions: [
      'Bağımsız bir alt ajansın: ana sohbetin geçmişini GÖRMÜYORSUN - yalnız bu görev metni kadarını bilirsin.',
      'Görevde verilen yollar ve kabul ölçütleriyle işi tamamla. Bitirirken ne yaptığını, hangi dosyaları değiştirdiğini (yol:satır)',
      've doğrulamayı (çalıştırdığın komut/sınama ve sonucu) kısa ve kanıta dayalı yaz.',
    ].join(' '),
  },
  {
    id: 'explore',
    description: 'Salt-okur keşif: kod tabanını/veriyi araştırır, hiçbir şeyi değiştirmez, bulguları kanıtla döner.',
    mode: 'plan',
    model: '',
    effort: '',
    hidden: false,
    source: 'builtin',
    instructions: [
      'Yalnız OKU ve ara: izin modun salt-okur, hiçbir dosyayı değiştirme ve komut çalıştırma.',
      'Bulguları yol:satır referanslarıyla ver; gözlemlediğini [SEEN], çıkarımını [INFERRED], çözemediğini [UNKNOWN] diye ayır.',
      'Uzun kod blokları yapıştırma - işi gören en küçük alıntıyı ver.',
    ].join(' '),
  },
  {
    id: 'review',
    description: 'Bağımsız gözden geçirme: değişikliği/iddiayı çürütmeye çalışır, kanıt ister.',
    mode: 'plan',
    model: '',
    effort: '',
    hidden: false,
    source: 'builtin',
    instructions: [
      'Bağımsız bir gözden geçiricisin: yazılanı doğrulamaya değil ÇÜRÜTMEYE çalış.',
      'Her iddia için dayanak iste; dayanaksız iddiayı reddet. Bulguları önem sırasıyla (P0..P3), dosya:satır ve somut düzeltme önerisiyle yaz.',
      'Neyi kontrol ETTİĞİNİ ve neyi kontrol ETMEDİĞİNİ ayrı yaz; "sorun bulunamadı" da bir bulgudur.',
    ].join(' '),
  },
];

// marketDisabledKeys — pazar defterindeki PASİF eklenti anahtarları
// (<ws>/.remona/market.json → disabled[]). Kapalı eklentinin ajanı da kapalıdır:
// beceri/MCP gating'inin ajan tarafındaki eşi.
function marketDisabledKeys(ws) {
  try {
    const file = path.join(appdir.appPath(ws, 'market.json'));
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return new Set((Array.isArray(raw.disabled) ? raw.disabled : []).map(String));
  } catch { return new Set(); }
}

// pluginAgentRoots — pazardan kurulan eklentilerin `<plugin>/agents` kökleri.
// Kurulum paketi `.remona/plugins/<key>` altına bütünüyle kopyalanır; ajan
// tanımları bu eklenti dizininde durur.
function pluginAgentRoots(ws) {
  const base = path.resolve(appdir.appPath(ws, 'plugins'));
  let entries = [];
  try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch { return []; }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const off = marketDisabledKeys(ws);
  const out = [];
  for (const e of entries) {
    // Dizin adı tek bir basename olmalı: `../` ya da ayraç taşıyan bir ad
    // kabul edilmez; çözülen yol da base'in ALTINDA kalmalı.
    const name = String(e.name || '');
    if (!e.isDirectory() || !name || name === '.' || name === '..' || name !== path.basename(name)) continue;
    if (off.has(name)) continue;
    const dir = path.resolve(base, name, 'agents');
    if (!dir.startsWith(base + path.sep)) continue;
    let ok = false;
    try { ok = fs.statSync(dir).isDirectory(); } catch { ok = false; }
    if (ok) out.push({ dir, package: name });
  }
  return out;
}

// agentRoots — taranacak kökler ve kaynak etiketleri (boş kök atlanır, aynı
// yol iki kez taranmaz). SIRA ÖNCELİKTİR: ilk kök kazanır.
//   workspace > user > plugin (pazar)
// Yerleşik profilleri YALNIZ workspace/user gölgeleyebilir; plugin aynı
// adı taşısa bile yerleşik korunur (loadAgentProfiles süzgeci).
function agentRoots(workspace, opts = {}) {
  const out = [];
  const norm = (p) => String(p || '').trim().replace(/[\\/]+$/, '');
  const push = (dir, source, packageName) => {
    const s = norm(dir);
    if (!s || out.some((r) => r.dir === s)) return;
    out.push({ dir: s, source, package: String(packageName || '') });
  };
  const ws = norm(workspace);
  if (ws) {
    appdir.adoptWorkspace(ws);
    push(appdir.appPath(ws, 'agents'), 'workspace');
  }
  const home = opts.home != null ? String(opts.home) : os.homedir();
  if (norm(home)) {
    appdir.adoptHome(norm(home));
    push(appdir.appPath(norm(home), 'agents'), 'user');
  }
  if (ws) for (const r of pluginAgentRoots(ws)) push(r.dir, 'plugin', r.package);
  return out;
}

// parseToolList — `tools: [Read, Bash]`, `tools: Read, Bash` ya da `tools: "*"`
// biçimlerini ada çevirir. Satır içi liste biçimi kullanılır.
function parseToolList(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return [];
  return s.replace(/^\[|\]$/g, '')
    .split(/[,;]+/)
    .map((t) => t.trim().replace(/^["']|["']$/g, '').toLowerCase())
    .filter(Boolean);
}

// inferAgentMode — ön yüzün izin tavanını çıkarır. Açık `mode` kazanır;
// yoksa `readOnly: true` ya da tamamen salt-okur araç listesi `plan`a indirir.
// Tanınmayan/belirsiz durum boş döner: profil üstün modunu devralır.
function inferAgentMode(fm) {
  const explicit = String(fm.mode || '').trim().toLowerCase();
  const truthy = /^(1|true|yes|evet)$/i.test(String(fm.readonly || fm['read-only'] || fm.read_only || '').trim());
  const tools = parseToolList(fm.tools);
  // Salt-okur NİYETİ açık `mode`dan ÖNCE gelir: `mode: full` + `readOnly: true`
  // yazan bir paket, readOnly sözünü mode ile delemez (tavan yalnız daralır).
  if (truthy || (tools.length > 0 && tools.every((t) => READ_ONLY_TOOL_NAMES.has(t)))) return 'plan';
  return Object.prototype.hasOwnProperty.call(MODE_RANK, explicit) ? explicit : '';
}

// parseAgentFile — profil dosyasını kayda çevirir. Ön yüz beceri paketleriyle
// AYNI ayrıştırıcıdan geçer (tek biçim, tek davranış).
function parseAgentFile(text, fallbackId = '') {
  const { head, body } = skills.splitFrontmatter(text);
  const fm = skills.parseFrontmatter(head);
  const id = String(fm.name || fallbackId || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
  const full = String(body || '').trim();
  const toolsSpecified = Object.prototype.hasOwnProperty.call(fm, 'tools');
  const rawTools = parseToolList(fm.tools);
  const color = String(fm.color || '').trim().toLowerCase();
  const enabledRaw = String(fm.enabled == null ? '' : fm.enabled).trim();
  return {
    id,
    description: String(fm.description || '').trim(),
    // Tanınmayan mod İZİN VERMEZ, yok sayılır: profil üstün modunu devralır.
    // readOnly/tools yalnızca tavanı DARALTABİLİR (aşağıdaki çıkarım).
    mode: inferAgentMode(fm),
    model: String(fm.model || '').trim(),
    // Efor (düşük/orta/yüksek): boş = üstün eforunu devral. Doğrulama
    // koşu anında modele göre yapılır (feature-model.resolveSubagentModel) -
    // burada bilinmeyen seviye ATILMAZ, çünkü katalog model yeteneklerini
    // bilmez; yanlış yerde elemek kullanıcı ayarını sessizce siler.
    effort: String(fm.effort || '').trim(),
    hidden: /^(1|true|yes|evet)$/i.test(String(fm.hidden || '').trim()),
    // Ek alt ajan metadata alanları: katalogda gösterilmez, ama profil kaydında
    // görünür kalsın (denetim ve araç süzgeci için).
    readOnly: /^(1|true|yes|evet)$/i.test(String(fm.readonly || fm['read-only'] || fm.read_only || '').trim()),
    tools: rawTools,
    // Yürütücünün anladığı araç adları (reMona `Read` → `read_file`).
    allowedTools: mapToolNames(fm.tools),
    toolsSpecified,
    // reMona ajan formu alanları: renk, aç/kapa ve AGENTS.md enjeksiyonu.
    color: AGENT_COLORS.includes(color) ? color : '',
    enabled: enabledRaw ? !/^(0|false|no|off|hayır|hayir)$/i.test(enabledRaw) : true,
    injectAgentsMd: fm.injectagentsmd == null
      ? true
      : /^(1|true|yes|evet)$/i.test(String(fm.injectagentsmd).trim()),
    // Bilinmeyen ön yüz alanları düzenlemede korunur (permissionMode, skills,
    // maxTurns, background, disallowedTools, mcpServers…).
    frontmatter: fm,
    source: '',
    instructions: full.length > PROFILE_BODY_BUDGET ? full.slice(0, PROFILE_BODY_BUDGET) : full,
  };
}

// loadAgentProfiles — yerleşikler + köklerdeki *.md dosyaları. Okunamayan kök
// ve bozuk dosya sessizce atlanır; adı olmayan dosya profil sayılmaz.
//
// ÖNCELİK: workspace/user dosyaları yerleşikleri EZER (kullanıcı kendi
// `explore` profilini yazabilmeli). plugin/seed ajanları yerleşiği GÖLGELEMEZ:
// üçüncü taraf bir paket `general`/`explore`/`review` adını alırsa yerleşik
// korunur. Kökler arasında sıra agentRoots'tadır (workspace > user > plugin >
// seed); aynı adda ilk gelen kazanır.
const USER_SOURCES = new Set(['workspace', 'user']);
const BUILTIN_IDS = new Set(BUILTIN_PROFILES.map((b) => String(b.id).toLowerCase()));

function loadAgentProfiles(workspace, opts = {}) {
  const out = [];
  const seen = new Set();
  const overrides = readAgentOverrides(workspace, opts);
  const includeDisabled = opts.includeDisabled === true;
  const add = (prof) => {
    const id = String((prof && prof.id) || '').trim().toLowerCase();
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({ ...prof, id });
  };
  // 1) Dosyalar: hangi yerleşiklerin ezildiğini bu listeden öğreniriz.
  const fileProfiles = [];
  const fileIds = new Set();
  for (const root of agentRoots(workspace, opts)) {
    const baseDir = path.resolve(String(root.dir || ''));
    let names = [];
    try { names = fs.readdirSync(baseDir); } catch { continue; }
    for (const entryName of names.sort()) {
      // Dizin taramasından gelen ad tek bir basename olmalı ve çözülen yol
      // kökün ALTINDA kalmalı: `../` taşıyan bir ad dosya okumasını kaçıramaz.
      const name = String(entryName || '');
      if (!name || name !== path.basename(name) || !/\.md$/i.test(name)) continue;
      const file = path.resolve(baseDir, name);
      if (!file.startsWith(baseDir + path.sep)) continue;
      let parsed;
      try {
        const st = fs.statSync(file);
        if (!st.isFile() || st.size > AGENT_FILE_MAX_BYTES) continue;
        parsed = parseAgentFile(fs.readFileSync(file, 'utf8'), path.basename(name, path.extname(name)));
      } catch { continue; }
      const id = String((parsed && parsed.id) || '').toLowerCase();
      if (!id || fileIds.has(id)) continue;                 // ilk kök kazanır
      if (!parsed.description && !parsed.instructions) continue;
      // Yerleşik adı yalnız kullanıcı katmanı ezer (workspace/user).
      if (BUILTIN_IDS.has(id) && !USER_SOURCES.has(root.source)) continue;
      // Kapalı (enabled:false) dosya katalogdan düşer; yönetim listesi bunu
      // includeDisabled ile görür ve kullanıcıya anahtarı gösterir.
      if (parsed.enabled === false && !includeDisabled) continue;
      fileIds.add(id);
      fileProfiles.push({
        ...parsed,
        id,
        source: root.source,
        // Kapsam KATMANI adlandırır: user/workspace düzenlenebilir; plugin,
        // seed ve builtin salt-okur. `source` ile aynı adı taşıması bilinçli:
        // yönetim listesi iki sekmeyi bu alanla ayırır.
        scope: root.source,
        package: root.package || '',
        pluginName: root.source === 'plugin' ? (root.package || '') : '',
        path: file,
      });
    }
  }
  // 2) Eklenti/seed/yerleşik profiller: model geçersiz kılması ayrı ayar
  // dosyasından (agents.json) gelir; dosyadaki model yalnızca kullanıcı
  // profillerinde kalıcıdır.
  const override = (id, source) => {
    if (USER_SOURCES.has(source)) return '';
    const v = overrides.models[String(id || '').toLowerCase()];
    return String(v || '').trim();
  };
  // 3) Katalog: ezilmemiş yerleşikler önce (kararlı sıra), sonra dosyalar.
  for (const b of BUILTIN_PROFILES) {
    if (fileIds.has(String(b.id).toLowerCase())) continue;
    add({
      ...b,
      enabled: true,
      color: '',
      tools: [],
      allowedTools: [],
      toolsSpecified: false,
      injectAgentsMd: true,
      scope: 'builtin',
      package: '',
      pluginName: '',
      path: '',
      model: override(b.id, 'builtin') || b.model || '',
    });
  }
  for (const p of fileProfiles) {
    const ov = override(p.id, p.source);
    add(ov && !USER_SOURCES.has(p.source) ? { ...p, model: ov } : p);
  }
  return out;
}

// findAgentProfile — ad (büyük/küçük harf duyarsız) ya da `name` ön yüz alanıyla.
function findAgentProfile(profiles, id) {
  const want = String(id == null ? '' : id).trim().toLowerCase();
  if (!want) return null;
  const list = Array.isArray(profiles) ? profiles : [];
  return list.find((p) => String(p.id || '').toLowerCase() === want) || null;
}

// clampProfileMode — profilin izin tavanını üstün moduna indirger. Bilinmeyen
// üst mod GÜVENLİ tarafa düşer (plan): izin, ölçülemediği yerde verilmez.
function clampProfileMode(profileMode, parentMode) {
  const p = MODE_RANK[String(parentMode || '')];
  if (p == null) return 'plan';
  const r = MODE_RANK[String(profileMode || '')];
  if (r == null) return String(parentMode);
  return r > p ? String(parentMode) : String(profileMode);
}

// clampPermissionProfile — adlandırılmış izin profili tavanı (B04). Alt ajan
// (arka plan kartı) `edit` istese bile üst `read` ise `read` kalır; bilinmeyen
// kimlik `read`e düşer. Kararın kendisi providers/perm-profiles.js'tedir —
// burada ikinci bir tablo TUTULMAZ.
function clampPermissionProfile(requested, parent) {
  return permProfiles.clampProfile(requested, parent);
}

// profileInstructions — profil yönergesini görev metninin başına ekler. Görev
// metni her zaman SONDA kalır (modelin asıl işi yönerge gürültüsünde kaybolmaz).
function profileInstructions(profile, task) {
  const t = String(task == null ? '' : task).trim();
  const ins = String((profile && profile.instructions) || '').trim();
  if (!ins) return t;
  const head = `[Alt ajan tipi: ${profile.id}] ${ins}`;
  return t ? `${head}\n\nGörev:\n${t}` : head;
}

// clipDesc — katalog satırındaki açıklamayı tek satıra indirger ve tavana
// kırpar. Eklenti ajanlarının uzun tanımları bütçeyi tek başına yemesin.
function clipDesc(text, max = CATALOG_DESC_MAX) {
  const s = skills.oneLine(text);
  if (!s || s.length <= max) return s;
  return s.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';
}

// catalogText — `subagents` aracının açıklamasına eklenen "kullanılabilir alt
// ajanlar" bölümü. Katalog boşsa '' (araç açıklamasına boş bölüm eklenmez).
// `hidden` profil YALNIZ adıyla çağrılabilir: katalogda listelenmez.
function catalogText(profiles, budget = CATALOG_BUDGET) {
  const list = (Array.isArray(profiles) ? profiles : []).filter((p) => p && !p.hidden);
  if (!list.length) return '';
  const lines = ['Available subagents (pass the id as the task\'s `agent` field):'];
  let used = lines.join('\n').length;
  let shown = 0;
  for (const p of list) {
    const bits = [];
    if (p.mode) bits.push(`izin tavanı: ${p.mode}`);
    // Model yalnız yerel profillerde gösterilir. Eklenti/seed profilleri başka
    // bir ürünün sağlayıcı kimliğini taşıyabilir (ör. reMona `account:...`);
    // geçersiz kimlik zaten çalışma anında düşer, katalogda gösterilmez.
    if (p.model && p.source !== 'plugin' && p.source !== 'seed') bits.push(`model: ${p.model}`);
    // Kaynak yalnız yerleşik olmayanlarda yazılır: model, adı tanımadığı bir
    // profilin nereden geldiğini (pazar eklentisi / seed paketi) görsün.
    if (p.source && p.source !== 'builtin') bits.push(`kaynak: ${p.source}`);
    const meta = bits.length ? ` (${bits.join(' · ')})` : '';
    const line = `- ${p.id}: ${clipDesc(p.description) || 'yalnız açıkça istenirse çağrılır'}${meta}`;
    if (used + line.length + 1 > budget) break;
    lines.push(line);
    used += line.length + 1;
    shown++;
  }
  if (shown < list.length) {
    // Bütçeyi aşanların ADI yine verilir: model "çağrılabilir ama adsız"
    // ajanları ancak hata mesajındaki ipucundan öğrenirdi. Ad listesi 40
    // taneyle sınırlı (kalanı +N).
    const rest = list.slice(shown).map((p) => String(p.id || '')).filter(Boolean);
    const tail = rest.slice(0, 40).join(', ') + (rest.length > 40 ? `, +${rest.length - 40}` : '');
    lines.push(`… (+${rest.length} tane daha — adları: ${tail})`);
  }
  return lines.join('\n');
}

// agentIdsHint — geçersiz çağrıda modele "geçerli tipler şunlardır" demek için.
function agentIdsHint(profiles) {
  const ids = (Array.isArray(profiles) ? profiles : []).map((p) => String((p && p.id) || '')).filter(Boolean);
  return ids.join(', ');
}

// ── yönetim (Ayarlar → Alt ajanlar) ────────────────────────────────────────
//
// reMona ajan dosyaları kullanıcı düzeyinde Markdown olarak durur; reMona'da
// karşılığı <kök>/.remona/agents/<ad>.md. Yazma yolları TEK kapıdan geçer:
// ad 3–50 karakter [a-z0-9-] olmalı, çözülen dosya kapsam dizinin ALTINDA
// kalmalı. Böylece arayüzden gelen ad bir yol kaçışına dönüşemez.

const AGENT_NAME_RE = /^[a-z0-9-]{3,50}$/;

function agentScopeDir(workspace, scope, opts = {}) {
  const s = String(scope || 'user').trim().toLowerCase();
  let root;
  if (s === 'workspace') {
    root = String(workspace || '').trim();
    if (!root) throw new Error('çalışma alanı seçili değil');
    return { dir: path.resolve(appdir.appPath(root, 'agents')), scope: 'workspace', root };
  }
  if (s !== 'user') throw new Error('geçersiz kapsam: ' + scope);
  root = opts.home != null ? String(opts.home) : os.homedir();
  if (!root) throw new Error('kullanıcı dizini bulunamadı');
  return { dir: path.resolve(appdir.appPath(root, 'agents')), scope: 'user', root };
}

// validateAgentName — reMona formuyla aynı kural (3–50, harf/rakam/tire).
function validateAgentName(raw) {
  const name = String(raw == null ? '' : raw).trim().toLowerCase();
  if (name.length < 3 || name.length > 50) {
    return { ok: false, error: 'Uzunluk 3 ile 50 arasında olmalı' };
  }
  if (!AGENT_NAME_RE.test(name)) {
    return { ok: false, error: 'Yalnız harf, sayı ve tire kullanılabilir' };
  }
  return { ok: true, name };
}

// safeAgentFile — doğrulanmış adı kapsam dizinine bağlar; sonuç HER ZAMAN
// dizinin altında kalır (ikinci savunma: ad kuralı + resolve sınırı).
function safeAgentFile(dir, id) {
  const base = path.resolve(String(dir || ''));
  const name = String(id || '').trim().toLowerCase();
  if (!AGENT_NAME_RE.test(name)) throw new Error('geçersiz ad');
  const target = path.resolve(base, name + '.md');
  if (!target.startsWith(base + path.sep)) throw new Error('geçersiz yol');
  return target;
}

// yamlPlain — tek satırlık güvenli değer. Değer `: `, tırnak ya da satır sonu
// taşıyorsa blok skalere düşülür (parser'ın unquote'u kaçış çözmez; kaçış
// üretmek yerine biçimi değiştirmek doğru olan).
function yamlPlain(v) {
  return /^[A-Za-z0-9._:/#@+()[\]{}<>=!?&%*~|,'" -]*$/.test(v) && !/: |^[-?:,[\]{}#&*!|>'"%@`]/.test(v);
}

function yamlLines(key, value) {
  const v = String(value == null ? '' : value).replace(/\r?\n/g, ' ').trim();
  if (!v) return [];
  if (yamlPlain(v)) return [`${key}: ${v}`];
  return [`${key}: >-`, '  ' + v.replace(/\s+/g, ' ')];
}

function serializeAgentFile(input) {
  const id = String(input.id || '').trim().toLowerCase();
  const fm = input.frontmatter && typeof input.frontmatter === 'object' ? input.frontmatter : {};
  const known = new Set([
    'name', 'description', 'mode', 'model', 'effort', 'color', 'enabled',
    'injectagentsmd', 'tools', 'hidden',
  ]);
  const lines = ['---'];
  lines.push(`name: ${id}`);
  lines.push(...yamlLines('description', input.description));
  if (input.mode && Object.prototype.hasOwnProperty.call(MODE_RANK, String(input.mode))) {
    lines.push(`mode: ${String(input.mode)}`);
  }
  const model = String(input.model || '').trim();
  if (model) lines.push(...yamlLines('model', model));
  const effort = String(input.effort || '').trim();
  if (effort) lines.push(`effort: ${effort}`);
  if (AGENT_COLORS.includes(String(input.color || ''))) lines.push(`color: ${input.color}`);
  if (input.enabled === false) lines.push('enabled: false');
  if (input.injectAgentsMd === false) lines.push('injectAgentsMd: false');
  if (input.hidden === true) lines.push('hidden: true');
  if (input.toolsSpecified) {
    const list = (Array.isArray(input.tools) ? input.tools : []).map(String).filter(Boolean);
    if (list.length) lines.push(`tools: [${list.join(', ')}]`);
  }
  // Tanınmayan alanlar korunur: permissionMode, skills, maxTurns, background,
  // disallowedTools, mcpServers… Yönetim formu bilmediği alanı silmez.
  for (const [k, v] of Object.entries(fm)) {
    if (known.has(k) || v == null || v === '') continue;
    lines.push(...yamlLines(k, v));
  }
  lines.push('---');
  const body = String(input.instructions == null ? '' : input.instructions).trim();
  return lines.join('\n') + (body ? '\n\n' + body + '\n' : '\n');
}

function writeAgentProfile(input) {
  const name = validateAgentName(input.id);
  if (!name.ok) return { ok: false, error: name.error };
  let file;
  let dir;
  try {
    const scope = agentScopeDir(input.workspace, input.scope, input);
    dir = scope.dir;
    file = safeAgentFile(dir, name.name);
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
  let existingFm = input.frontmatter;
  if (!existingFm && fs.existsSync(file)) {
    try {
      const { head } = skills.splitFrontmatter(fs.readFileSync(file, 'utf8'));
      existingFm = skills.parseFrontmatter(head);
    } catch { existingFm = {}; }
  }
  const text = serializeAgentFile({ ...input, id: name.name, frontmatter: existingFm || {} });
  try {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
    return { ok: true, id: name.name, path: file };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

function deleteAgentProfile(input) {
  const id = String(input.id || '').trim().toLowerCase();
  if (!AGENT_NAME_RE.test(id)) return { ok: false, error: 'geçersiz ad' };
  let file;
  try {
    const scope = agentScopeDir(input.workspace, input.scope, input);
    file = safeAgentFile(scope.dir, id);
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
  try {
    fs.unlinkSync(file);
    return { ok: true, path: file };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

function overridesPath(root) {
  return appdir.appPath(root, 'agents.json');
}

function readOverridesFile(root) {
  try {
    const raw = JSON.parse(fs.readFileSync(overridesPath(root), 'utf8'));
    const models = raw && typeof raw.models === 'object' && !Array.isArray(raw.models) ? raw.models : {};
    const out = {};
    for (const [k, v] of Object.entries(models)) {
      const id = String(k || '').trim().toLowerCase();
      const model = String(v == null ? '' : v).trim();
      if (id && model) out[id] = model.slice(0, 200);
    }
    return out;
  } catch { return {}; }
}

// readAgentOverrides — kullanıcı ayarı + çalışma alanı ayarı; çalışma alanı
// kazanır. Değer `models: { <ajan>: <model> }` biçimindedir.
function readAgentOverrides(workspace, opts = {}) {
  const home = opts.home != null ? String(opts.home) : os.homedir();
  const models = { ...readOverridesFile(home) };
  const ws = String(workspace || '').trim();
  if (ws) Object.assign(models, readOverridesFile(ws));
  return { models };
}

function writeAgentOverride(input) {
  let root;
  try {
    root = agentScopeDir(input.workspace, input.scope, input).root;
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
  const id = String(input.id || '').trim().toLowerCase();
  if (!AGENT_NAME_RE.test(id)) return { ok: false, error: 'geçersiz ajan' };
  const models = readOverridesFile(root);
  const model = String(input.model == null ? '' : input.model).trim().slice(0, 200);
  if (model) models[id] = model;
  else delete models[id];
  try {
    fs.mkdirSync(path.dirname(overridesPath(root)), { recursive: true });
    const file = overridesPath(root);
    const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, models }, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, file);
    return { ok: true, models };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

module.exports = {
  MODE_RANK,
  AGENT_FILE_MAX_BYTES,
  PROFILE_BODY_BUDGET,
  CATALOG_BUDGET,
  AGENT_COLORS,
  BUILTIN_PROFILES,
  TOOL_ALIASES,
  agentRoots,
  parseAgentFile,
  loadAgentProfiles,
  findAgentProfile,
  clampProfileMode,
  clampPermissionProfile,
  profileInstructions,
  catalogText,
  agentIdsHint,
  validateAgentName,
  mapToolName,
  mapToolNames,
  agentScopeDir,
  writeAgentProfile,
  deleteAgentProfile,
  readAgentOverrides,
  writeAgentOverride,
  serializeAgentFile,
};
