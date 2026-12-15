// reMona — ARAÇ SÖZLEŞMESİ KAYIT DEFTERİ (ANA SÜREÇ, saf katman, TEK KAYNAK).
//
// NEDEN: bir aracın politikası bugün beş ayrı yere dağılmıştır —
//   · mod üyeliği        → `presets.js` (MODE_TOOLS)
//   · izin kararı        → `permission.js` (MODE_RULES + actionForTool)
//   · çıktı bütçesi      → `agent.js` (BASH_OUTPUT_LIMIT, toolOutputPrune)
//   · paralel yürütme    → `agent.js` (runParallel + TOOL_PARALLEL_LIMIT)
//   · plan modu reddi    → `agent.js` (executeTool içindeki dal)
// Yeni bir araç eklemek beş dosyada değişiklik demekti ve biri unutulunca
// hata SESSİZ oluyordu (araç sunulur ama her çağrı reddedilir; ya da çıktı
// bütçesi uygulanmaz). Bu dosya araç başına politikayı TEK yerde toplar.
//
// SINIR (bilinçli): bu dosya KARAR VERMEZ, VERİ TAŞIR. Üyeliği hâlâ
// `presets.js` yazar, izni `permission.js` verir; ikisi de buradaki kaydı
// okumaya geçtiğinde tek kaynak gerçek olur. `check:toolcontract` kapısı
// aradaki farkı bugün ölçer: her sunulan araç burada TANIMLI olmak zorundadır.
//
// KANIT: sayısal alanlar `agent.js` sabitlerinden okunmuştur (BASH_OUTPUT_LIMIT
// = 128 KiB, BASH_TIMEOUT_DEFAULT_MS = 120 s, MAX_READ_LINES = 5000,
// GREP_MATCH_LIMIT = 400, GLOB_LIMIT = 500, MAX_FILE_BYTES = 16 MiB).
// Okuma/yazma ayrımı `permission.js`'in READ_ACTIONS / BROWSER_READ_ACTIONS /
// COMPUTER_READ_ACTIONS kümelerinden TÜRETİLİR — ikinci bir liste tutulmaz.

'use strict';

const permission = require('./permission.js');

const MODES = ['plan', 'build', 'ask', 'full'];

// aile adları — F8 (izin profilleri) bu adlar üzerinden "aile hep sorulsun"
// kuralı yazacak; serbest metin değil, kapalı küme.
const FAMILIES = {
  READ: 'read',
  SEARCH: 'search',
  WRITE: 'write',
  EDIT: 'edit',
  SHELL: 'shell',
  WEB: 'web',
  GOV: 'governance',
  CONTEXT: 'context',
  ENV: 'environment',
  DELEGATE: 'delegate',
  MEDIA: 'media',
  MCP: 'mcp',
  PLUGIN: 'plugin',
};

// sideEffectScope — aracın dokunduğu dünya. F8'de "bu kapsama dokunan her şey
// sorulsun" kuralı buradan türeyecek.
//   none       : hiçbir yeri değiştirmez (iz sürmez)
//   session    : yalnız koşu/oturum durumu (dosya yok)
//   workspace  : çalışma alanındaki dosyalar
//   local-temp : userData/geçici dosya (çalışma alanı dışı, ürün verisi değil)
//   process    : süreç başlatır/öldürür
//   network    : ağ isteği
//   desktop    : fare/klavye/pencere (kullanıcının masaüstü)
//   external   : dış servis (ağ + kimlik)

// resultBudget.strategy — sonucun modele nasıl ulaşacağı.
//   inline   : olduğu gibi (küçük sonuçlar)
//   truncate : tavana kırp, yönlü önizleme
//   artifact : tavan aşılırsa TAM çıktı dosyaya yazılır, modele yolu döner
//              (bugünkü `.remona/tool-output/` davranışı — kayıp yok)

function budget(strategy, maxBytes, previewBytes, direction) {
  return { strategy, maxBytes, preview: { maxBytes: previewBytes, direction } };
}

// cancellation — iptal edildiğinde ne olur. `cleanup: true` = yürütücü kendi
// artığını temizlemek zorunda (süreç ağacı, geçici dosya).
function cancel(cleanup, userVisibleMessage) {
  return { cleanup, userVisibleMessage };
}

const TOOLS = {
  // ── okuma / arama ────────────────────────────────────────────────────────
  read_file: {
    family: FAMILIES.READ,
    modes: ['plan', 'build', 'ask', 'full'],
    readOnly: true,
    destructive: 'no',
    concurrentSafe: true,
    pathScope: 'args.path',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'none',
    timeoutMs: null,
    maxOutputBytes: 16 * 1024 * 1024,
    resultBudget: budget('truncate', 16 * 1024 * 1024, 64 * 1024, 'head'),
    cancellation: cancel(false, 'Okuma iptal edildi.'),
    defer: false,
  },
  glob: {
    family: FAMILIES.SEARCH,
    modes: ['plan', 'build', 'ask', 'full'],
    readOnly: true,
    destructive: 'no',
    concurrentSafe: true,
    pathScope: 'none',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'none',
    timeoutMs: null,
    maxOutputBytes: 32768,
    resultBudget: budget('truncate', 32768, 32768, 'head'),
    cancellation: cancel(false, 'Arama iptal edildi.'),
    defer: false,
  },
  grep: {
    family: FAMILIES.SEARCH,
    modes: ['plan', 'build', 'ask', 'full'],
    readOnly: true,
    destructive: 'no',
    concurrentSafe: true,
    pathScope: 'none',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'none',
    timeoutMs: null,
    maxOutputBytes: 65536,
    resultBudget: budget('truncate', 65536, 65536, 'head'),
    cancellation: cancel(false, 'Arama iptal edildi.'),
    defer: false,
  },
  list_dir: {
    family: FAMILIES.READ,
    modes: ['plan', 'build', 'ask', 'full'],
    readOnly: true,
    destructive: 'no',
    concurrentSafe: true,
    pathScope: 'none',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'none',
    timeoutMs: null,
    maxOutputBytes: 65536,
    resultBudget: budget('truncate', 65536, 65536, 'head'),
    cancellation: cancel(false, 'Listeleme iptal edildi.'),
    defer: false,
  },
  codebase: {
    family: FAMILIES.CONTEXT,
    modes: ['plan', 'build', 'ask', 'full'],
    readOnly: true,
    destructive: 'no',
    concurrentSafe: true,
    pathScope: 'none',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'none',
    timeoutMs: null,
    maxOutputBytes: 65536,
    resultBudget: budget('truncate', 65536, 65536, 'head'),
    cancellation: cancel(false, 'Kod taraması iptal edildi.'),
    defer: false,
  },
  diagnostics: {
    family: FAMILIES.CONTEXT,
    modes: ['plan', 'build', 'ask', 'full'],
    // Derleyici/linter ÇALIŞTIRIR (süreç başlatır) ama dosya yazmaz.
    readOnly: true,
    destructive: 'no',
    concurrentSafe: true,
    pathScope: 'none',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'process',
    timeoutMs: { default: 120000, max: 600000 },
    maxOutputBytes: 131072,
    resultBudget: budget('truncate', 131072, 32768, 'head'),
    cancellation: cancel(true, 'Tanılama iptal edildi; derleyici süreçleri kapatıldı.'),
    defer: false,
  },
  lsp: {
    family: FAMILIES.CONTEXT,
    modes: ['plan', 'build', 'ask', 'full'],
    // Dil sunucusu ÇALIŞTIRIR (süreç) ama dosya yazmaz; sunucu yoksa hata döner.
    readOnly: true,
    destructive: 'no',
    concurrentSafe: true,
    pathScope: 'args.path',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'process',
    timeoutMs: { default: 120000, max: 600000 },
    maxOutputBytes: 131072,
    resultBudget: budget('truncate', 131072, 32768, 'head'),
    cancellation: cancel(true, 'LSP isteği iptal edildi; dil sunucusu kapatıldı.'),
    defer: false,
  },
  debug: {
    family: FAMILIES.CONTEXT,
    modes: ['plan', 'build', 'ask', 'full'],
    // Yığın izi/simge/test okur, `.remona/debug-context` altına kayıt yazar.
    readOnly: true,
    destructive: 'no',
    concurrentSafe: true,
    pathScope: 'workspace',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'workspace',
    timeoutMs: { default: 120000, max: 600000 },
    maxOutputBytes: 131072,
    resultBudget: budget('truncate', 131072, 32768, 'head'),
    cancellation: cancel(true, 'Hata ayıklama bağlamı iptal edildi; kısmi kayıt yazılmaz.'),
    defer: false,
  },
  memory: {
    family: FAMILIES.CONTEXT,
    modes: ['plan', 'build', 'ask', 'full'],
    // action:'append'/'write' dosya YAZAR; okuma tarafı salt okurdur.
    readOnly: 'by-action',
    readOnlyActions: ['read'],
    destructive: 'conditional',
    concurrentSafe: false,
    pathScope: 'workspace',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'workspace',
    timeoutMs: null,
    maxOutputBytes: 32768,
    resultBudget: budget('inline', 32768, 32768, 'head'),
    cancellation: cancel(false, 'Bellek işlemi iptal edildi.'),
    defer: false,
  },
  skill: {
    family: FAMILIES.CONTEXT,
    modes: ['plan', 'build', 'ask', 'full'],
    readOnly: true,
    destructive: 'no',
    concurrentSafe: true,
    pathScope: 'none',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'none',
    timeoutMs: null,
    maxOutputBytes: 65536,
    resultBudget: budget('truncate', 65536, 65536, 'head'),
    cancellation: cancel(false, 'Beceri okuması iptal edildi.'),
    defer: false,
  },

  // ── yazma / düzenleme ────────────────────────────────────────────────────
  write_file: {
    family: FAMILIES.WRITE,
    modes: ['build', 'ask', 'full'],
    readOnly: false,
    destructive: 'yes', // dosyanın tamamını değiştirir
    concurrentSafe: false,
    pathScope: 'args.path',
    approval: 'write',
    riskLevel: 'medium',
    sideEffectScope: 'workspace',
    timeoutMs: null,
    maxOutputBytes: 4096,
    resultBudget: budget('inline', 4096, 4096, 'head'),
    cancellation: cancel(false, 'Yazma iptal edildi; dosya değişmedi.'),
    defer: false,
  },
  edit_file: {
    family: FAMILIES.EDIT,
    modes: ['build', 'ask', 'full'],
    readOnly: false,
    destructive: 'no', // hedefli dize değişimi
    concurrentSafe: false,
    pathScope: 'args.path',
    approval: 'write',
    riskLevel: 'medium',
    sideEffectScope: 'workspace',
    timeoutMs: null,
    maxOutputBytes: 4096,
    resultBudget: budget('inline', 4096, 4096, 'head'),
    cancellation: cancel(false, 'Düzenleme iptal edildi; dosya değişmedi.'),
    defer: false,
  },
  patch: {
    family: FAMILIES.EDIT,
    modes: ['build', 'ask', 'full'],
    readOnly: false,
    destructive: 'yes', // `*** Delete File` taşır
    concurrentSafe: false,
    pathScope: 'workspace',
    approval: 'write',
    riskLevel: 'high',
    sideEffectScope: 'workspace',
    timeoutMs: null,
    maxOutputBytes: 8192,
    resultBudget: budget('inline', 8192, 8192, 'head'),
    cancellation: cancel(false, 'Yama iptal edildi; hiçbir dosya yazılmadı (bölümler önce doğrulanır).'),
    defer: false,
  },
  diagram: {
    family: FAMILIES.WRITE,
    modes: ['build', 'ask', 'full'],
    readOnly: false,
    destructive: 'no',
    concurrentSafe: true, // ayrı .svg dosyaları
    pathScope: 'args.save_path',
    // İzin tablosu bu aracı ask modunda AÇIKÇA serbest bırakır (şema üretimi
    // kullanıcının istediği çıktıdır); `check:toolcontract` bunu doğrular.
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'workspace',
    timeoutMs: null,
    maxOutputBytes: 2048,
    resultBudget: budget('inline', 2048, 2048, 'head'),
    cancellation: cancel(false, 'Diyagram üretimi iptal edildi.'),
    defer: false,
  },

  // ── kabuk / süreç ────────────────────────────────────────────────────────
  bash: {
    family: FAMILIES.SHELL,
    modes: ['plan', 'ask', 'full'],
    // Plan modunda SUNULUR ama yürütücü yalnız salt-okunur komut koşar
    // (permission.shellGate / cmd-parse.planModeDecision).
    readOnly: 'by-command',
    destructive: 'conditional',
    concurrentSafe: false,
    pathScope: 'workspace',
    approval: 'write',
    riskLevel: 'high',
    sideEffectScope: 'process',
    timeoutMs: { default: 120000, max: 600000 },
    maxOutputBytes: 128 * 1024,
    // Tavan aşılırsa TAM çıktı `.remona/tool-output/` altına yazılır (32 MiB
    // sert tavan, 7 gün TTL): kayıp yok, modele yol döner.
    resultBudget: budget('artifact', 128 * 1024, 8 * 1024, 'tail'),
    cancellation: cancel(true, 'Komut iptal edildi; süreç ağacı kapatıldı.'),
    defer: false,
  },
  background_process: {
    family: FAMILIES.SHELL,
    modes: ['build', 'ask', 'full'],
    readOnly: 'by-action',
    readOnlyActions: ['list', 'read'],
    destructive: 'conditional', // kill tüm süreç ağacını öldürür
    concurrentSafe: true,
    pathScope: 'none',
    approval: 'write',
    riskLevel: 'medium',
    sideEffectScope: 'process',
    timeoutMs: null,
    maxOutputBytes: 32768,
    resultBudget: budget('truncate', 32768, 8192, 'tail'),
    cancellation: cancel(true, 'Arka plan işi iptal edildi; süreç ağacı kapatıldı.'),
    defer: false,
  },

  // ── web ──────────────────────────────────────────────────────────────────
  web_fetch: {
    family: FAMILIES.WEB,
    modes: ['plan', 'build', 'ask', 'full'],
    readOnly: true,
    destructive: 'no',
    concurrentSafe: true,
    pathScope: 'none',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'network',
    timeoutMs: { default: 30000, max: 120000 },
    maxOutputBytes: 131072,
    resultBudget: budget('truncate', 131072, 32768, 'head'),
    cancellation: cancel(false, 'İstek iptal edildi.'),
    defer: false,
  },
  web_search: {
    family: FAMILIES.WEB,
    modes: ['plan', 'build', 'ask', 'full'],
    readOnly: true,
    destructive: 'no',
    concurrentSafe: true,
    pathScope: 'none',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'network',
    timeoutMs: { default: 30000, max: 120000 },
    maxOutputBytes: 131072,
    resultBudget: budget('truncate', 131072, 32768, 'head'),
    cancellation: cancel(false, 'Arama iptal edildi.'),
    defer: false,
  },

  // ── yönetişim ────────────────────────────────────────────────────────────
  todo: {
    family: FAMILIES.GOV,
    modes: ['plan', 'build', 'ask', 'full'],
    // Listeyi değiştirir ama DOSYA yazmaz; kapsam oturumdur.
    readOnly: false,
    destructive: 'no',
    concurrentSafe: true,
    pathScope: 'none',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'session',
    timeoutMs: null,
    maxOutputBytes: 4096,
    resultBudget: budget('inline', 4096, 4096, 'head'),
    cancellation: cancel(false, 'Güncelleme iptal edildi.'),
    defer: false,
  },
  question: {
    family: FAMILIES.GOV,
    modes: ['plan', 'build', 'ask', 'full'],
    readOnly: true,
    destructive: 'no',
    // Kullanıcıyı BEKLETİR: paralel koşarsa diğer çağrılar boşa gider.
    concurrentSafe: false,
    pathScope: 'none',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'session',
    timeoutMs: null,
    maxOutputBytes: 8192,
    resultBudget: budget('inline', 8192, 8192, 'head'),
    cancellation: cancel(false, 'Soru iptal edildi.'),
    defer: false,
  },
  finish: {
    family: FAMILIES.GOV,
    modes: ['plan', 'build', 'ask', 'full'],
    readOnly: false,
    destructive: 'no',
    concurrentSafe: false, // koşuyu bitirir
    pathScope: 'none',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'session',
    timeoutMs: null,
    maxOutputBytes: 2048,
    resultBudget: budget('inline', 2048, 2048, 'head'),
    cancellation: cancel(false, 'Bitiriş iptal edildi.'),
    defer: false,
  },
  list_mcp_resources: {
    family: FAMILIES.MCP,
    modes: ['plan', 'build', 'ask', 'full'],
    readOnly: true,
    destructive: 'no',
    concurrentSafe: true,
    pathScope: 'none',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'network',
    timeoutMs: { default: 30000, max: 120000 },
    maxOutputBytes: 65536,
    resultBudget: budget('truncate', 65536, 32768, 'head'),
    cancellation: cancel(false, 'Kaynak listesi iptal edildi.'),
    defer: false,
  },
  read_mcp_resource: {
    family: FAMILIES.MCP,
    modes: ['plan', 'build', 'ask', 'full'],
    readOnly: true,
    destructive: 'no',
    concurrentSafe: true,
    pathScope: 'none',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'network',
    timeoutMs: { default: 30000, max: 120000 },
    maxOutputBytes: 131072,
    resultBudget: budget('truncate', 131072, 32768, 'head'),
    cancellation: cancel(false, 'Kaynak okuması iptal edildi.'),
    defer: false,
  },
  mcp_tools: {
    family: FAMILIES.MCP,
    modes: ['plan', 'build', 'ask', 'full'],
    // Katalog aracı: listeler ve koşu içi etkin kümeyi büyütür; sunucuya iş atmaz.
    readOnly: true,
    destructive: 'no',
    concurrentSafe: true,
    pathScope: 'none',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'session',
    timeoutMs: null,
    maxOutputBytes: 65536,
    resultBudget: budget('truncate', 65536, 32768, 'head'),
    cancellation: cancel(false, 'Katalog iptal edildi.'),
    defer: false,
  },

  // ── ortam (isteğe bağlı, kullanıcı ayarına bağlı) ────────────────────────
  browser: {
    family: FAMILIES.ENV,
    modes: ['plan', 'build', 'ask', 'full'],
    readOnly: 'by-action',
    readOnlyActions: Array.from(permission.BROWSER_READ_ACTIONS),
    destructive: 'conditional',
    concurrentSafe: false,
    pathScope: 'none',
    approval: 'write',
    riskLevel: 'medium',
    sideEffectScope: 'network',
    timeoutMs: { default: 30000, max: 120000 },
    maxOutputBytes: 131072,
    resultBudget: budget('truncate', 131072, 16384, 'tail'),
    cancellation: cancel(false, 'Tarayıcı eylemi iptal edildi.'),
    defer: true,
  },
  computer: {
    family: FAMILIES.ENV,
    modes: ['full'],
    readOnly: 'by-action',
    readOnlyActions: Array.from(permission.COMPUTER_READ_ACTIONS),
    destructive: 'conditional',
    concurrentSafe: false,
    pathScope: 'none',
    approval: 'always',
    riskLevel: 'high',
    sideEffectScope: 'desktop',
    timeoutMs: { default: 60000, max: 300000 },
    maxOutputBytes: 262144,
    resultBudget: budget('truncate', 262144, 8192, 'tail'),
    cancellation: cancel(false, 'Masaüstü eylemi iptal edildi.'),
    defer: true,
  },
  design_ref: {
    family: FAMILIES.CONTEXT,
    modes: ['plan', 'build', 'ask', 'full'],
    readOnly: true,
    destructive: 'no',
    concurrentSafe: true,
    pathScope: 'none',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'none',
    timeoutMs: null,
    maxOutputBytes: 65536,
    resultBudget: budget('truncate', 65536, 32768, 'head'),
    cancellation: cancel(false, 'Tasarım okuması iptal edildi.'),
    defer: false,
  },
  design_preview: {
    family: FAMILIES.CONTEXT,
    modes: ['plan', 'build', 'ask', 'full'],
    // Kare alır (userData'ya yazar) ama ÇALIŞMA ALANINA yazmaz: plan modunda da açık.
    readOnly: false,
    destructive: 'no',
    concurrentSafe: false,
    pathScope: 'none',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'local-temp',
    timeoutMs: { default: 60000, max: 240000 },
    maxOutputBytes: 262144,
    resultBudget: budget('truncate', 262144, 8192, 'tail'),
    cancellation: cancel(true, 'Önizleme iptal edildi; tarayıcı kapatıldı.'),
    defer: true,
  },
  generate_image: {
    family: FAMILIES.MEDIA,
    modes: ['build', 'ask', 'full'],
    readOnly: false,
    destructive: 'no',
    concurrentSafe: true,
    pathScope: 'none',
    approval: 'write',
    riskLevel: 'medium',
    sideEffectScope: 'external',
    timeoutMs: { default: 120000, max: 300000 },
    maxOutputBytes: 4096,
    resultBudget: budget('inline', 4096, 4096, 'head'),
    cancellation: cancel(false, 'Görsel üretimi iptal edildi.'),
    defer: true,
  },
  collab: {
    family: FAMILIES.DELEGATE,
    modes: ['plan', 'build', 'ask', 'full'],
    readOnly: false,
    destructive: 'no',
    concurrentSafe: true,
    pathScope: 'workspace',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'workspace',
    timeoutMs: null,
    maxOutputBytes: 8192,
    resultBudget: budget('inline', 8192, 8192, 'head'),
    cancellation: cancel(false, 'Koordinasyon iptal edildi.'),
    defer: false,
  },
  // ── paylaşılan görev panosu (bkz. providers/team-board.js) ──────────────
  // Dördü de HER modda sunulur (plan dahil): pano proje dosyası değil,
  // `.remona/team/board.jsonl` altındaki koordinasyon durumudur — `todo`nun
  // oturum durumu gibi. list/get salt-okurdur; create/update pano dosyasına
  // yazar. Onay kapısı YOK: pano yerel koordinasyon verisidir, proje dosyası
  // değiştirmez (gerçek yazma kapısı `collab` talepleridir).
  team_task_create: {
    family: FAMILIES.DELEGATE,
    modes: ['plan', 'build', 'ask', 'full'],
    readOnly: false,
    destructive: 'no',
    concurrentSafe: false,
    pathScope: 'workspace',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'workspace',
    timeoutMs: null,
    maxOutputBytes: 4096,
    resultBudget: budget('inline', 4096, 4096, 'head'),
    cancellation: cancel(false, 'Görev oluşturma iptal edildi; pano değişmedi.'),
    defer: false,
  },
  team_task_list: {
    family: FAMILIES.DELEGATE,
    modes: ['plan', 'build', 'ask', 'full'],
    readOnly: true,
    destructive: 'no',
    concurrentSafe: true,
    pathScope: 'workspace',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'none',
    timeoutMs: null,
    maxOutputBytes: 8192,
    resultBudget: budget('truncate', 8192, 8192, 'head'),
    cancellation: cancel(false, 'Görev listesi iptal edildi.'),
    defer: false,
  },
  team_task_get: {
    family: FAMILIES.DELEGATE,
    modes: ['plan', 'build', 'ask', 'full'],
    readOnly: true,
    destructive: 'no',
    concurrentSafe: true,
    pathScope: 'workspace',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'none',
    timeoutMs: null,
    maxOutputBytes: 4096,
    resultBudget: budget('inline', 4096, 4096, 'head'),
    cancellation: cancel(false, 'Görev okuması iptal edildi.'),
    defer: false,
  },
  team_task_update: {
    family: FAMILIES.DELEGATE,
    modes: ['plan', 'build', 'ask', 'full'],
    readOnly: false,
    destructive: 'no',
    concurrentSafe: false,
    pathScope: 'workspace',
    approval: 'never',
    riskLevel: 'low',
    sideEffectScope: 'workspace',
    timeoutMs: null,
    maxOutputBytes: 4096,
    resultBudget: budget('inline', 4096, 4096, 'head'),
    cancellation: cancel(false, 'Görev güncelleme iptal edildi; pano değişmedi.'),
    defer: false,
  },
  subagents: {
    family: FAMILIES.DELEGATE,
    // ÖLÇÜLEN GERÇEK: plan modunda da sunuluyor (agent.js `if (opts.delegate)`
    // dalı mod süzgeci koymuyor). Plan modu salt-okunur olduğu için bu
    // SORGULANACAK bir davranış: alt ajanlar plan modunda yazabiliyor mu?
    // Kayıt gerçeği yazar; niyet netleşince burası düzeltilir (F1 notu).
    modes: ['plan', 'build', 'ask', 'full'],
    readOnly: false,
    destructive: 'conditional',
    concurrentSafe: false,
    pathScope: 'workspace',
    approval: 'never',
    riskLevel: 'medium',
    sideEffectScope: 'process',
    timeoutMs: null,
    maxOutputBytes: 65536,
    resultBudget: budget('truncate', 65536, 16384, 'head'),
    cancellation: cancel(true, 'Alt ajanlar durduruldu.'),
    defer: false,
  },

  // ── video yüzeyi (ayrı araç kümesi: coder araçları sunulmaz) ─────────────
  video_project: {
    family: FAMILIES.MEDIA,
    modes: ['build', 'ask', 'full'],
    readOnly: false,
    destructive: 'no',
    concurrentSafe: false,
    pathScope: 'workspace',
    approval: 'write',
    riskLevel: 'low',
    sideEffectScope: 'workspace',
    timeoutMs: null,
    maxOutputBytes: 4096,
    resultBudget: budget('inline', 4096, 4096, 'head'),
    cancellation: cancel(false, 'Video projesi iptal edildi.'),
    defer: false,
  },
  video_storyboard: {
    family: FAMILIES.MEDIA,
    modes: ['build', 'ask', 'full'],
    readOnly: false,
    destructive: 'no',
    concurrentSafe: false,
    pathScope: 'workspace',
    approval: 'write',
    riskLevel: 'low',
    sideEffectScope: 'workspace',
    timeoutMs: null,
    maxOutputBytes: 8192,
    resultBudget: budget('truncate', 8192, 8192, 'head'),
    cancellation: cancel(false, 'Storyboard iptal edildi.'),
    defer: false,
  },
  video_still: {
    family: FAMILIES.MEDIA,
    modes: ['build', 'ask', 'full'],
    readOnly: false,
    destructive: 'no',
    concurrentSafe: false,
    pathScope: 'workspace',
    approval: 'write',
    riskLevel: 'low',
    sideEffectScope: 'workspace',
    timeoutMs: { default: 120000, max: 300000 },
    maxOutputBytes: 2048,
    resultBudget: budget('inline', 2048, 2048, 'head'),
    cancellation: cancel(false, 'Kare üretimi iptal edildi.'),
    defer: false,
  },
  video_render: {
    family: FAMILIES.MEDIA,
    modes: ['build', 'ask', 'full'],
    readOnly: false,
    destructive: 'no',
    concurrentSafe: false,
    pathScope: 'workspace',
    approval: 'write',
    riskLevel: 'medium',
    sideEffectScope: 'workspace',
    timeoutMs: { default: 600000, max: 1800000 },
    maxOutputBytes: 4096,
    resultBudget: budget('inline', 4096, 4096, 'head'),
    cancellation: cancel(true, 'Render iptal edildi; kodlayıcı kapatıldı.'),
    defer: false,
  },
};

// ── dinamik ad uzayları ────────────────────────────────────────────────────
// MCP araçları (`mcp__<sunucu>__<araç>`) ve eklenti araçları çalışma anında
// gelir; kayıt defteri bunları TEK TEK tutamaz. Desen eşlemesi politika verir,
// `source` alanı da kapının "tanımsız mı yoksa dinamik mi" ayrımını yapmasını
// sağlar.
const DYNAMIC = [
  {
    source: 'mcp',
    test: (name) => /^mcp__[A-Za-z0-9_-]+__[A-Za-z0-9_-]+$/.test(String(name)),
    family: FAMILIES.MCP,
    readOnly: 'by-server', // sunucu tarafındaki araç neyse o
    destructive: 'conditional',
    concurrentSafe: true,
    pathScope: 'none',
    approval: 'always', // dış sunucu + bilinmeyen etki
    riskLevel: 'medium',
    sideEffectScope: 'external',
    timeoutMs: { default: 60000, max: 300000 },
    resultBudget: budget('truncate', 131072, 16384, 'head'),
    cancellation: cancel(false, 'MCP çağrısı iptal edildi.'),
    defer: true, // şemalar tembel yüklenir
  },
  {
    source: 'plugin',
    // Eklenti araç adları SABİT ÖNEK TAŞIMAZ (plugins.js: yalnız `mcp__`
    // ayrılmıştır). Kayıt defteri bu yüzden adla değil KAYNAKLA ayrılır:
    // çağıran, adın eklentiden geldiğini bilir (opts.pluginTools).
    test: () => false,
    family: FAMILIES.PLUGIN,
    readOnly: false,
    destructive: 'conditional',
    concurrentSafe: false,
    pathScope: 'workspace',
    approval: 'always',
    riskLevel: 'high',
    sideEffectScope: 'workspace',
    timeoutMs: { default: 120000, max: 600000 },
    resultBudget: budget('truncate', 65536, 16384, 'head'),
    cancellation: cancel(true, 'Eklenti aracı iptal edildi.'),
    defer: true,
  },
];

// ── okuyucular ─────────────────────────────────────────────────────────────

function names() {
  return Object.keys(TOOLS);
}

// get — araç kaydı; yoksa null (fail-closed: çağıran karar verir).
function get(name) {
  const key = String(name == null ? '' : name);
  if (Object.prototype.hasOwnProperty.call(TOOLS, key)) return TOOLS[key];
  return null;
}

// dynamicOf — ad dinamik bir uzaya mı ait? 'mcp' | 'plugin' | null.
// `hint` çağırandan gelir: eklenti araç listesinde geçen ad 'plugin'dir.
function dynamicOf(name, hint) {
  const key = String(name == null ? '' : name);
  for (const d of DYNAMIC) if (d.test(key)) return { source: d.source, contract: d };
  if (hint === 'plugin') return { source: 'plugin', contract: DYNAMIC.find((d) => d.source === 'plugin') };
  return null;
}

// resolve — sabit kayıt → dinamik desen → null sırasıyla çözer.
function resolve(name, hint) {
  const fixed = get(name);
  if (fixed) return { source: 'fixed', contract: fixed };
  return dynamicOf(name, hint) || null;
}

// isReadOnly — tek çağrı için salt-okuma kararı. `action` yalnız
// `readOnly: 'by-action'` araçlarında anlamlıdır; eksikse fail-closed (false).
function isReadOnly(name, action) {
  const rec = get(name);
  if (!rec) {
    const dyn = dynamicOf(name);
    if (!dyn) return false;
    return dyn.contract.readOnly === true;
  }
  if (rec.readOnly === true) return true;
  if (rec.readOnly === false) return false;
  if (rec.readOnly === 'by-command') return false; // plan modu kapısı ayrı yerde
  if (rec.readOnly === 'by-server') return false;
  if (rec.readOnly === 'by-action') {
    const list = Array.isArray(rec.readOnlyActions) ? rec.readOnlyActions : [];
    return list.includes(String(action == null ? '' : action));
  }
  return false;
}

// familyOf — izin profilleri (F8) ve onay kartı gruplaması için.
function familyOf(name, hint) {
  const r = resolve(name, hint);
  return r ? r.contract.family : null;
}

// parallelSafe — iki çağrı AYNI anda koşabilir mi?
// Kural: ikisi de `concurrentSafe` VE aynı hedef yola yazmıyor olmalı.
// Yol karşılaştırması çağıranda normalize edilir (bkz. agent.js pathScope);
// burada yalnız politika verisi taşınır.
function parallelSafe(a, b, samePath) {
  const ra = resolve(a && a.name, a && a.hint);
  const rb = resolve(b && b.name, b && b.hint);
  if (!ra || !rb) return { ok: false, reason: 'tanımsız araç' };
  if (!ra.contract.concurrentSafe || !rb.contract.concurrentSafe) {
    return { ok: false, reason: `${(a && a.name) || '?'} / ${(b && b.name) || '?'} eşzamanlı güvenli değil` };
  }
  if (samePath) return { ok: false, reason: 'aynı dosya hedefi' };
  return { ok: true, reason: '' };
}

module.exports = {
  MODES,
  FAMILIES,
  TOOLS,
  DYNAMIC,
  names,
  get,
  dynamicOf,
  resolve,
  isReadOnly,
  familyOf,
  parallelSafe,
};
