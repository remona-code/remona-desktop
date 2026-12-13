// reMona — PAYLAŞILAN GÖREV PANOSU (takım panosu).
//
// SORUN: aynı çalışma alanında paralel alt ajanlar, yan yana sohbetler ve AYRI
// uygulama pencereleri çalışır. providers/collab.js "şu anda kim hangi yolu
// tutuyor" sorusunu yanıtlar (canlı, kısa ömürlü talepler); ama "hangi işler
// var, hangisi kimde, hangisi neye bağlı, ne bitti" sorusunun KALICI ve
// süreçler arası bir cevabı yoktu. Bu katman o cevabı verir: görev sahipliği,
// bağımlılık (DAG) ve kaybolan-güncelleme koruması (CAS).
//
// ÇÖZÜM: çalışma alanındaki TEK bir append-only günlük:
//
//   <ws>/.remona/team/board.jsonl     ← yalnız EKLENİR, yerinde düzenlenmez
//
// Durum bu günlüğün REPLAY'i ile türetilir; iki pencere aynı dosyayı okur ve
// aynı sonucu görür. Günlük ayrıca denetlenebilir bir geçmiş bırakır: hangi
// görev, kim tarafından, hangi revizyonda değişti — kaybolmaz.
//
// NEDEN TEK JSON DOSYASI DEĞİL: oku-değiştir-yaz iki süreçte birinin
// değişikliğini yutar (kaybolan güncelleme). Ekleme yarışı çok daha küçüktür
// ve her satır kendi başına anlamlıdır; çökmeden kalan YARIM son satır
// replay'de sessizce atlanır (uyarı günlüğe düşer).
//
// SIKIŞTIRMA: günlük 2 MB'ı aşınca tek bir `board/snapshot` olayına indirilir
// (önce geçici dosya, sonra atomik rename). Sıkıştırma görevleri/tombstone'ları
// KORUR; id sayacı da korunur (kimlik yeniden kullanılmaz).
//
// SINIR (dürüstçe yazılır): çok süreçli yarışta SON-YAZAN KAZANIR. CAS
// (`expectedRevision`) kaybolan güncellemelerin çoğunu yakalar, ama iki süreç
// aynı revizyonu aynı anda okursa ikisi de yazabilir; replay son olayı esas
// alır. Atomik bir çapraz-süreç kilidi YOK — bu, kabuk tek-yazıcı günlüğünün
// süreç-içi karşılığıdır. Windows'ta dosya kilidi kırılgandır; bu katmanın işi
// koordinasyonu GÖRÜNÜR ve kayıpsız-görünür kılmak, kusursuz bir dağıtık kilit
// kurmak değildir.
//
// KURALLAR (hepsi burada, tek yerde):
//   · kimlik `task-<n>`: monoton artar; tombstone'lar dahil ASLA yeniden
//     kullanılmaz (günlükten türetilir),
//   · `dependsOn`: görev var olmalı, kendine bağlanamaz, tekrar edemez, DÖNGÜ
//     reddedilir; claim yalnız TÜM bağımlılıklar `completed` iken yapılabilir,
//   · her değişiklik CAS'tır: `expectedRevision` güncel değilse
//     `TEAM_TASK_STALE_REVISION` ve güncelleme YAZILMAZ,
//   · sahiplik: `claim` sahipsiz/pending görevi alır; complete/release/reopen
//     yalnız SAHİBİ tarafından; edit sahipsiz görevde herkese, sahipli görevde
//     yalnız sahibine; assign sahipsiz görevi devreder, sahipli görevi yalnız
//     sahibi devredebilir; delete sahipsiz görevde herkese, sahipli görevde
//     yalnız sahibine,
//   · silme = TOMBSTONE: kayıt tarihiyle durur, aktif listede görünmez, aktif
//     bağımlı görev varken silinemez (`TEAM_TASK_HAS_DEPENDENTS`),
//   · `writeScopes` çakışması UYARIDIR, asla engel değil: panonun işi yazmayı
//     yasaklamak değil, iki görevin aynı dosyalara dokunacağını GÖSTERMEKTİR
//     (gerçek yazma kapısı providers/collab.js talepleridir),
//   · tüm hatalar TİPLİ: `TeamBoardError.code` (`TEAM_TASK_*`).
//
// Prototip kirlenmesi yok: günlükten okunan nesneler ALAN ALAN yeniden kurulur
// (asla `Object.assign`/spread ile ham veri taşınmaz); `__proto__` anahtarı
// taşıyan olaylar yok sayılır.
'use strict';

const fs = require('fs');
const path = require('path');
const appdir = require('./appdir');

// ── sabitler ────────────────────────────────────────────────────────────────

// Pano dizini çalışma alanının yerel veri kökünün altında yaşar; `.remona`
// adı appdir'den okunur (ürün adı değişince tek yerden güncellenir).
const DIR = ['team'];
const LOG_NAME = 'board.jsonl';
const FORMAT = 1;
const SNAPSHOT_EVENT = 'board/snapshot';
const TASK_EVENT = 'board/task';
const SNAPSHOT_BYTES = 2 * 1024 * 1024; // 2 MB — üstünde günlük anlık görüntüye iner

const STATUSES = ['pending', 'in_progress', 'completed'];
// `delete` listede ayrıdır: plan sözleşmesindeki eylemlerin yanında tombstone
// ancak bu eylemle üretilebilir (silme = tarih koruyan tombstone).
const ACTIONS = ['claim', 'complete', 'release', 'reopen', 'edit', 'assign', 'delete'];

const LIMITS = Object.freeze({
  maxTasks: 256,
  subjectChars: 200,
  descriptionChars: 4000,
  dependsOnMax: 32,
  writeScopesMax: 20,
  scopeChars: 200,
  ownerChars: 120,
});

const ERROR_CODES = Object.freeze({
  INVALID_ARGUMENT: 'TEAM_TASK_INVALID_ARGUMENT',
  NOT_FOUND: 'TEAM_TASK_NOT_FOUND',
  LIMIT: 'TEAM_TASK_LIMIT',
  DEPENDENCY_CYCLE: 'TEAM_TASK_DEPENDENCY_CYCLE',
  STALE_REVISION: 'TEAM_TASK_STALE_REVISION',
  DELETED: 'TEAM_TASK_DELETED',
  UNAUTHORIZED: 'TEAM_TASK_UNAUTHORIZED',
  ALREADY_CLAIMED: 'TEAM_TASK_ALREADY_CLAIMED',
  BLOCKED: 'TEAM_TASK_BLOCKED',
  INVALID_TRANSITION: 'TEAM_TASK_INVALID_TRANSITION',
  HAS_DEPENDENTS: 'TEAM_TASK_HAS_DEPENDENTS',
  IO: 'TEAM_TASK_IO',
});

const TASK_ID_RE = /^task-([1-9][0-9]*)$/;

// TeamBoardError — tüm panonun tek hata tipi. `code` çağıranın (araç katmanı,
// testler, D4 paneli) metne bakmadan karar vermesini sağlar; `message` insan
// içindir ve ne yapılacağını söyler.
class TeamBoardError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'TeamBoardError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new TeamBoardError(code, message);
}

// ── küçük yardımcılar ───────────────────────────────────────────────────────

function isTaskId(value) {
  return TASK_ID_RE.test(String(value == null ? '' : value));
}

// normalizeScope — yazma kapsamı: çalışma alanına göreli, POSIX ayırıcı,
// baştaki `/` ve sondaki `/` yok. Karşılaştırma bu biçim üzerinden yapılır.
function normalizeScope(raw) {
  let s = String(raw == null ? '' : raw).trim().replace(/\\/g, '/');
  while (s.startsWith('./')) s = s.slice(2);
  while (s.startsWith('/')) s = s.slice(1);
  while (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  return s.slice(0, LIMITS.scopeChars);
}

// scopeOverlap — iki kapsam çakışıyor mu? Tam eşleşme, dizin kapsama
// (`src` ⊇ `src/app.js`) ve `*` (tüm çalışma alanı) çakışır sayılır. Bu
// karşılaştırma yalnız UYARI üretir; hiçbir eylemi engellemez.
function scopeOverlap(a, b) {
  const x = normalizeScope(a);
  const y = normalizeScope(b);
  if (!x || !y) return false;
  if (x === y) return true;
  if (x === '*' || y === '*') return true;
  return x.startsWith(y + '/') || y.startsWith(x + '/');
}

function positiveInt(value, field, max) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) fail(ERROR_CODES.INVALID_ARGUMENT, `${field} pozitif tam sayı olmalı`);
  if (max != null && n > max) fail(ERROR_CODES.INVALID_ARGUMENT, `${field} en çok ${max} olabilir`);
  return n;
}

function requireText(value, field, max) {
  const text = value == null ? '' : String(value);
  if (!text.trim()) fail(ERROR_CODES.INVALID_ARGUMENT, `${field} boş olamaz`);
  if (text.length > max) fail(ERROR_CODES.INVALID_ARGUMENT, `${field} en çok ${max} karakter olabilir (verilen: ${text.length})`);
  return text;
}

function optionalText(value, field, max) {
  if (value == null) return '';
  const text = String(value);
  if (text.length > max) fail(ERROR_CODES.INVALID_ARGUMENT, `${field} en çok ${max} karakter olabilir (verilen: ${text.length})`);
  return text;
}

function cloneTask(task) {
  const out = {
    id: task.id,
    subject: task.subject,
    description: task.description,
    status: task.status,
    owner: task.owner == null ? null : String(task.owner),
    dependsOn: Array.isArray(task.dependsOn) ? task.dependsOn.slice() : [],
    writeScopes: Array.isArray(task.writeScopes) ? task.writeScopes.slice() : [],
    revision: Number(task.revision) || 1,
    createdAt: Number(task.createdAt) || 0,
    updatedAt: Number(task.updatedAt) || 0,
  };
  if (task.deleted === true) {
    out.deleted = true;
    out.deletedAt = Number(task.deletedAt) || 0;
  }
  return out;
}

// view — dışarıya verilen görev KOPYADIR: çağıran panonun iç durumunu
// değiştiremez (aksi hâlde `state()` sonucunu kurcalayan bir araç sessizce
// tüm panoyu bozardı).
function view(task) {
  return cloneTask(task);
}

// taskNumber — `task-<n>` kimliğinin sayısal değeri (bilinmeyen biçimde 0).
function taskNumber(id) {
  const m = TASK_ID_RE.exec(String(id == null ? '' : id));
  return m ? Number(m[1]) : 0;
}

function sortByNumber(a, b) {
  return taskNumber(a.id) - taskNumber(b.id);
}

// coerceTask — günlük satırındaki ham görevi GÜVENLİ biçime çevirir. Alanlar
// tek tek okunur (ham nesne spread edilmez): `__proto__` gibi tuhaf anahtarlar
// prototype'e sızamaz.
function coerceTask(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = String(raw.id == null ? '' : raw.id);
  if (!isTaskId(id)) return null;
  const status = STATUSES.includes(String(raw.status)) ? String(raw.status) : 'pending';
  const out = {
    id,
    subject: String(raw.subject == null ? '' : raw.subject).slice(0, LIMITS.subjectChars),
    description: String(raw.description == null ? '' : raw.description).slice(0, LIMITS.descriptionChars),
    status,
    owner: raw.owner == null ? null : String(raw.owner).slice(0, LIMITS.ownerChars),
    dependsOn: (Array.isArray(raw.dependsOn) ? raw.dependsOn : [])
      .map((x) => String(x == null ? '' : x))
      .filter(isTaskId)
      .slice(0, LIMITS.dependsOnMax),
    writeScopes: (Array.isArray(raw.writeScopes) ? raw.writeScopes : [])
      .map(normalizeScope)
      .filter(Boolean)
      .slice(0, LIMITS.writeScopesMax),
    revision: Number.isSafeInteger(raw.revision) && raw.revision >= 1 ? raw.revision : 1,
    createdAt: Number(raw.createdAt) || 0,
    updatedAt: Number(raw.updatedAt) || 0,
  };
  if (raw.deleted === true) {
    out.deleted = true;
    out.deletedAt = Number(raw.deletedAt) || 0;
  }
  return out;
}

// ── depo: okuma / replay ────────────────────────────────────────────────────

function boardDir(workspace) {
  return path.join(workspace, appdir.APP_DIR, ...DIR);
}
function boardFile(workspace) {
  return path.join(boardDir(workspace), LOG_NAME);
}

// emptyState — aynı şekle sahip boş durum (testler ve ilk açılış için).
function emptyState() {
  return { tasks: new Map(), maxTaskNumber: 0 };
}

// readState — günlüğü baştan sona oynatır. Bozuk satır (çökme artığı) atlanır
// ve `log`a bildirilir: bir satır yüzünden tüm pano kaybedilmez. Bilinmeyen
// olay türleri yok sayılır (ileri sürüm uyumluluğu).
function readState(cfg) {
  const state = emptyState();
  let text = '';
  try {
    text = fs.readFileSync(cfg.file, 'utf8');
  } catch {
    return state; // dosya yok: boş pano (ilk yazmada oluşur)
  }
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      cfg.log(`team-board: bozuk günlük satırı atlandı (satır ${i + 1})`);
      continue;
    }
    if (!ev || typeof ev !== 'object') continue;
    if (ev.type === SNAPSHOT_EVENT) {
      // Anlık görüntü günlüğü SIFIRLAR: öncesindeki olaylar onun içinde
      // özetlenmiştir; sonrasındaki olaylar normal replay ile eklenir.
      state.tasks = new Map();
      const list = Array.isArray(ev.tasks) ? ev.tasks : [];
      for (const raw of list) {
        const task = coerceTask(raw);
        if (task) state.tasks.set(task.id, task);
      }
    } else if (ev.type === TASK_EVENT) {
      const task = coerceTask(ev.task);
      if (task) state.tasks.set(task.id, task);
    }
  }
  for (const id of state.tasks.keys()) state.maxTaskNumber = Math.max(state.maxTaskNumber, taskNumber(id));
  return state;
}

// appendEvent — günlüğe TEK satır. Yazılamazsa TİPLİ hata: çağıran "görev
// oluştu" diyemez (sessiz kayıp, panonun en kötü arızasıdır).
function appendEvent(cfg, event) {
  try {
    fs.mkdirSync(cfg.dir, { recursive: true });
    fs.appendFileSync(cfg.file, JSON.stringify(event) + '\n', 'utf8');
  } catch (e) {
    fail(ERROR_CODES.IO, `görev günlüğü yazılamadı: ${String((e && e.message) || e)}`);
  }
}

// writeAtomic — önce geçici dosya, sonra rename (rename atomiktir): sıkıştırma
// sırasında çökme, panoyu YARIM bir dosyayla baş başa bırakmaz.
function writeAtomic(file, text) {
  const tmp = file + '.' + process.pid + '.' + Math.random().toString(36).slice(2, 8) + '.tmp';
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* yoksay: zaten yok */ }
    fail(ERROR_CODES.IO, `pano sıkıştırılamadı: ${String((e && e.message) || e)}`);
  }
}

// maybeCompact — günlük 2 MB'ı aştıysa tek `board/snapshot` olayına indir.
// Sıkıştırma BAKIM işidir: başarısız olursa olay zaten günlükte durur, pano
// doğru çalışmaya devam eder — bu yüzden hata FIRLATILMAZ, loglanır.
function maybeCompact(cfg, state) {
  let size = 0;
  try {
    size = fs.statSync(cfg.file).size;
  } catch {
    return false;
  }
  if (size <= cfg.snapshotBytes) return false;
  const at = cfg.now();
  const event = {
    v: FORMAT,
    type: SNAPSHOT_EVENT,
    at,
    tasks: [...state.tasks.values()].map(cloneTask),
  };
  try {
    fs.mkdirSync(cfg.dir, { recursive: true });
    writeAtomic(cfg.file, JSON.stringify(event) + '\n');
    cfg.log(`team-board: günlük ${size} bayttan anlık görüntüye sıkıştırıldı (${event.tasks.length} görev)`);
    return true;
  } catch (e) {
    cfg.log(`team-board: sıkıştırma başarısız (günlük korunuyor): ${String((e && e.message) || e)}`);
    return false;
  }
}

// ── doğrulama ───────────────────────────────────────────────────────────────

// normalizeDepends — bağımlılık listesi: biçim, tekrar, kendine bağlanma ve
// VARLIK denetimi. Döngü burada değil, grafiğin tamamında aranır (aşağıda).
function normalizeDepends(values, tasks, selfId) {
  if (values == null) return [];
  if (!Array.isArray(values)) fail(ERROR_CODES.INVALID_ARGUMENT, 'dependsOn bir dizi olmalı');
  if (values.length > LIMITS.dependsOnMax) {
    fail(ERROR_CODES.INVALID_ARGUMENT, `dependsOn en çok ${LIMITS.dependsOnMax} görev olabilir (verilen: ${values.length})`);
  }
  const out = [];
  const seen = new Set();
  for (const raw of values) {
    const id = String(raw == null ? '' : raw).trim();
    if (!isTaskId(id)) fail(ERROR_CODES.INVALID_ARGUMENT, `geçersiz bağımlılık kimliği: ${id || '(boş)'} — biçim task-<n>`);
    if (selfId && id === selfId) fail(ERROR_CODES.DEPENDENCY_CYCLE, `görev ${selfId} kendine bağımlı olamaz`);
    if (seen.has(id)) fail(ERROR_CODES.INVALID_ARGUMENT, `bağımlılık tekrar ediyor: ${id}`);
    const dep = tasks.get(id);
    if (!dep || dep.deleted) fail(ERROR_CODES.NOT_FOUND, `bağımlı görev yok: ${id}`);
    seen.add(id);
    out.push(id);
  }
  return out;
}

// normalizeScopes — yazma kapsamları: dizi, adet, normalize + tekilleştirme.
function normalizeScopes(values) {
  if (values == null) return [];
  if (!Array.isArray(values)) fail(ERROR_CODES.INVALID_ARGUMENT, 'writeScopes bir dizi olmalı');
  if (values.length > LIMITS.writeScopesMax) {
    fail(ERROR_CODES.INVALID_ARGUMENT, `writeScopes en çok ${LIMITS.writeScopesMax} yol olabilir (verilen: ${values.length})`);
  }
  const out = [];
  const seen = new Set();
  for (const raw of values) {
    if (typeof raw !== 'string') fail(ERROR_CODES.INVALID_ARGUMENT, 'writeScopes öğeleri metin olmalı');
    const scope = normalizeScope(raw);
    if (!scope || seen.has(scope)) continue;
    seen.add(scope);
    out.push(scope);
  }
  return out;
}

// hasCycle — grafikte döngü var mı? (beyaz/gri/siyah DFS). Tombstone'lar
// grafiğin parçası SayILMAZ: silinmiş bir düğüme bağlı görev olamaz (silme,
// bağımlı görev varken reddedilir), ama eski günlüklerden kalan bir kayda
// karşı savunma olarak burada da atlanır.
function hasCycle(tasks) {
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map();
  const visit = (id) => {
    const task = tasks.get(id);
    if (!task || task.deleted) return false;
    const state = color.get(id) || WHITE;
    if (state === GRAY) return true;
    if (state === BLACK) return false;
    color.set(id, GRAY);
    for (const dep of task.dependsOn) {
      if (visit(dep)) return true;
    }
    color.set(id, BLACK);
    return false;
  };
  for (const id of tasks.keys()) {
    if (visit(id)) return true;
  }
  return false;
}

// assertDag — her değişiklikten sonra GRAFİĞİN TAMAMI doğrulanır: yeni bir
// görev döngüyü yalnız komşuları üzerinden kurmaz; döngü kontrolü tek noktada
// ve tüm görevler üzerinde yapılır.
function assertDag(tasks) {
  if (hasCycle(tasks)) fail(ERROR_CODES.DEPENDENCY_CYCLE, 'görev bağımlılıklarında döngü var (görev zinciri kendine dönüyor)');
}

// assertRevision — CAS: çağıranın okuduğu revizyon hâlâ güncel mi? Değilse
// güncelleme YAZILMAZ (iki ajanın birbirinin işini sessizce ezmesi engellenir).
function assertRevision(task, expectedRevision) {
  if (task.revision !== expectedRevision) {
    fail(ERROR_CODES.STALE_REVISION, `görev ${task.id} revizyonu eskimiş: beklenen ${expectedRevision}, güncel ${task.revision}`);
  }
}

// assertReady — claim/assign için bağımlılık kapısı: TÜM bağımlılıklar
// `completed` olmalı. Eksik bağımlılık varsa görev alınamaz.
function assertReady(tasks, task) {
  const pending = task.dependsOn.filter((id) => {
    const dep = tasks.get(id);
    return !dep || dep.deleted || dep.status !== 'completed';
  });
  if (pending.length) {
    fail(ERROR_CODES.BLOCKED, `görev ${task.id} hazır değil: tamamlanmamış bağımlılıklar: ${pending.join(', ')}`);
  }
}

// assertOwner — sahipli eylem: yalnız sahibi. (reMona'da ayrıca bir "lead"
// rolü YOK; her koşu kendi sohbet kimliğiyle konuşur ve pano sahipliği bu
// kimliğe bağlar.)
function assertOwner(task, by) {
  if (task.owner !== by) {
    fail(ERROR_CODES.UNAUTHORIZED, `görev ${task.id} sahibi ${task.owner || 'yok'}: bu eylemi yalnız sahibi yapabilir`);
  }
}

// ── türetilmiş görünümler ───────────────────────────────────────────────────

// scopeWarnings — aktif görevler arasında yazma kapsamı çakışması. Ölçüt:
// en az biri `in_progress` (planlanan iş çakışması ancak biri başlayınca
// anlamlı olur), ikisi de aynı sahibe ait DEĞİL (kendi görevleri arasında
// çakışma uyarı üretmez) ve kapsamlar örtüşüyor. Uyarı ASLA engel değildir.
function scopeWarnings(tasks) {
  const active = [...tasks.values()].filter((t) => !t.deleted && t.status !== 'completed').sort(sortByNumber);
  const warnings = [];
  for (let i = 0; i < active.length && warnings.length < 20; i++) {
    for (let j = i + 1; j < active.length && warnings.length < 20; j++) {
      const a = active[i];
      const b = active[j];
      if (a.status !== 'in_progress' && b.status !== 'in_progress') continue;
      if (a.owner && a.owner === b.owner) continue;
      let hit = null;
      for (const sa of a.writeScopes) {
        for (const sb of b.writeScopes) {
          if (scopeOverlap(sa, sb)) { hit = [sa, sb]; break; }
        }
        if (hit) break;
      }
      if (!hit) continue;
      warnings.push({
        a: a.id,
        b: b.id,
        subjectA: a.subject,
        subjectB: b.subject,
        pathA: hit[0],
        pathB: hit[1],
      });
    }
  }
  return warnings;
}

// ── fabrika ─────────────────────────────────────────────────────────────────

// createBoard — bir çalışma alanının panosu. Her çağrı diskten REPLAY yapar:
// aynı süreçte (ve ayrı pencerede) yazan başka bir ajanın olayları görülür.
// Kurulum ucuzdur; bu yüzden araç katmanı her çağrıda taze bir pano kurar.
function createBoard(workspace, options = {}) {
  const raw = String(workspace == null ? '' : workspace).trim();
  if (!raw) fail(ERROR_CODES.INVALID_ARGUMENT, 'çalışma alanı yolu gerekli');
  const root = path.resolve(raw);
  const maxTasks = options.maxTasks == null
    ? LIMITS.maxTasks
    : positiveInt(options.maxTasks, 'maxTasks', LIMITS.maxTasks);
  const snapshotBytes = options.snapshotBytes == null
    ? SNAPSHOT_BYTES
    : positiveInt(options.snapshotBytes, 'snapshotBytes');
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const log = typeof options.log === 'function' ? options.log : () => {};
  const cfg = {
    workspace: root,
    dir: boardDir(root),
    file: boardFile(root),
    maxTasks,
    snapshotBytes,
    now,
    log,
  };

  // by — aktör kimliği: boş olamaz (sahiplik kimliğe bağlanır; anonim aktör
  // kendi görevini bile ayırt edemezdi).
  function actorOf(meta) {
    const by = String((meta && meta.by) == null ? '' : meta.by).trim();
    if (!by) fail(ERROR_CODES.INVALID_ARGUMENT, 'işlemi yapan aktör (`by`) gerekli');
    return by.slice(0, LIMITS.ownerChars);
  }

  // limits — çağıranın (araç/panel) sınırları modele söyleyebilmesi için.
  function limits() {
    return {
      maxTasks: cfg.maxTasks,
      subjectChars: LIMITS.subjectChars,
      descriptionChars: LIMITS.descriptionChars,
      dependsOnMax: LIMITS.dependsOnMax,
      writeScopesMax: LIMITS.writeScopesMax,
    };
  }

  // create — sahipsiz, `pending` görev. Kimlik günlükten türetilir
  // (maxTaskNumber + 1): tombstone'lar da sayıldığı için ASLA yeniden kullanılmaz.
  function create(input, meta = {}) {
    const spec = input && typeof input === 'object' ? input : {};
    const by = actorOf(meta);
    const state = readState(cfg);
    const active = [...state.tasks.values()].filter((t) => !t.deleted).length;
    if (active >= cfg.maxTasks) {
      fail(ERROR_CODES.LIMIT, `görev tavanı doldu (${cfg.maxTasks} aktif görev): önce tamamlananları sil ya da süren bir görevi bitir`);
    }
    const subject = requireText(spec.subject, 'subject', LIMITS.subjectChars);
    const description = optionalText(spec.description, 'description', LIMITS.descriptionChars);
    const dependsOn = normalizeDepends(spec.dependsOn, state.tasks);
    const writeScopes = normalizeScopes(spec.writeScopes);
    const number = state.maxTaskNumber + 1;
    const id = `task-${number}`;
    if (state.tasks.has(id)) fail(ERROR_CODES.LIMIT, 'görev kimliği uzayı tükendi');
    const at = cfg.now();
    const task = {
      id,
      subject,
      description,
      status: 'pending',
      owner: null,
      dependsOn,
      writeScopes,
      revision: 1,
      createdAt: at,
      updatedAt: at,
    };
    const next = new Map(state.tasks);
    next.set(id, task);
    assertDag(next);
    state.tasks = next;
    state.maxTaskNumber = number;
    appendEvent(cfg, { v: FORMAT, type: TASK_EVENT, at, by, action: 'create', task: cloneTask(task) });
    maybeCompact(cfg, state);
    return view(task);
  }

  // get — kimlikle tek görev; tombstone DA döner (`deleted: true`): tarih
  // korunur, "ne oldu" sorusu yanıtlanır. Bilinmeyen kimlik → null.
  function get(id) {
    const taskId = String(id == null ? '' : id).trim();
    if (!taskId) return null;
    const state = readState(cfg);
    const task = state.tasks.get(taskId);
    return task ? view(task) : null;
  }

  // list — aktif görevler (varsayılan: completed hariç) + yazma kapsamı
  // uyarıları. `status` verilirse TAM süzgeç uygulanır (completed dahil).
  function list(options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    const status = opts.status == null || opts.status === '' ? '' : String(opts.status).trim().toLowerCase();
    if (status && !STATUSES.includes(status)) {
      fail(ERROR_CODES.INVALID_ARGUMENT, `bilinmeyen durum: ${status} — geçerli: ${STATUSES.join(', ')}`);
    }
    const includeCompleted = opts.includeCompleted === true;
    const state = readState(cfg);
    const tasks = [];
    for (const task of [...state.tasks.values()].sort(sortByNumber)) {
      if (task.deleted) continue;
      if (status) {
        if (task.status !== status) continue;
      } else if (!includeCompleted && task.status === 'completed') {
        continue;
      }
      tasks.push(view(task));
    }
    return { tasks, warnings: scopeWarnings(state.tasks) };
  }

  // update — CAS'lı tek geçiş. `patch` yalnız eylemle ilgili alanları taşır:
  // edit → subject/description/writeScopes/dependsOn, assign → owner.
  // Revision her başarılı geçişte ARTAR; `updatedAt` tazelenir.
  function update(id, expectedRevision, patch, meta = {}) {
    const taskId = String(id == null ? '' : id).trim();
    if (!isTaskId(taskId)) fail(ERROR_CODES.INVALID_ARGUMENT, `geçersiz görev kimliği: ${taskId || '(boş)'} — biçim task-<n>`);
    const action = String(meta.action == null ? '' : meta.action).trim().toLowerCase();
    if (!ACTIONS.includes(action)) {
      fail(ERROR_CODES.INVALID_ARGUMENT, `bilinmeyen eylem: ${action || '(boş)'} — geçerli: ${ACTIONS.join(', ')}`);
    }
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
      fail(ERROR_CODES.INVALID_ARGUMENT, 'expectedRevision pozitif tam sayı olmalı (team_task_get/list çıktısındaki revizyon)');
    }
    const by = actorOf(meta);
    const spec = patch && typeof patch === 'object' ? patch : {};
    const state = readState(cfg);
    const current = state.tasks.get(taskId);
    if (!current) fail(ERROR_CODES.NOT_FOUND, `görev yok: ${taskId} — team_task_list ile kimlikleri gör`);
    if (current.deleted) fail(ERROR_CODES.DELETED, `görev ${taskId} silinmiş (tombstone): kimlik yeniden kullanılmaz, yeni görev aç`);
    assertRevision(current, expectedRevision);

    const next = cloneTask(current);
    switch (action) {
      case 'claim': {
        if (next.owner != null && next.owner !== by) {
          fail(ERROR_CODES.ALREADY_CLAIMED, `görev ${next.id} başka bir sahipte (${next.owner}): önce sahibinden bırakmasını/atamayı iste`);
        }
        if (next.status !== 'pending') {
          fail(ERROR_CODES.INVALID_TRANSITION, `görev ${next.id} '${next.status}': yalnız pending görev claim edilebilir`);
        }
        assertReady(state.tasks, next);
        next.status = 'in_progress';
        next.owner = by;
        break;
      }
      case 'complete': {
        assertOwner(next, by);
        if (next.status !== 'in_progress') {
          fail(ERROR_CODES.INVALID_TRANSITION, `görev ${next.id} '${next.status}': yalnız in_progress görev tamamlanabilir`);
        }
        next.status = 'completed';
        break;
      }
      case 'release': {
        assertOwner(next, by);
        if (next.status !== 'in_progress') {
          fail(ERROR_CODES.INVALID_TRANSITION, `görev ${next.id} '${next.status}': yalnız in_progress görev bırakılabilir`);
        }
        next.status = 'pending';
        next.owner = null;
        break;
      }
      case 'reopen': {
        assertOwner(next, by);
        if (next.status !== 'completed') {
          fail(ERROR_CODES.INVALID_TRANSITION, `görev ${next.id} '${next.status}': yalnız completed görev yeniden açılabilir`);
        }
        next.status = 'pending';
        next.owner = null;
        break;
      }
      case 'edit': {
        // Sahipsiz pending görev herkesçe düzeltilebilir (henüz kimsenin işi
        // değil); sahipli görevi yalnız sahibi düzenler.
        if (next.owner != null) assertOwner(next, by);
        const has = spec.subject !== undefined || spec.description !== undefined
          || spec.writeScopes !== undefined || spec.dependsOn !== undefined;
        if (!has) {
          fail(ERROR_CODES.INVALID_ARGUMENT, 'edit için subject/description/writeScopes/dependsOn alanlarından en az biri gerekli');
        }
        if (spec.subject !== undefined) next.subject = requireText(spec.subject, 'subject', LIMITS.subjectChars);
        if (spec.description !== undefined) next.description = optionalText(spec.description, 'description', LIMITS.descriptionChars);
        if (spec.writeScopes !== undefined) next.writeScopes = normalizeScopes(spec.writeScopes);
        if (spec.dependsOn !== undefined) next.dependsOn = normalizeDepends(spec.dependsOn, state.tasks, next.id);
        break;
      }
      case 'assign': {
        // Devir: sahipsiz görevi herkes sahiplendirebilir; sahipli görevi
        // yalnız sahibi devreder (başkasının işini çalmak yok).
        if (next.owner != null) assertOwner(next, by);
        if (next.status === 'completed') {
          fail(ERROR_CODES.INVALID_TRANSITION, `görev ${next.id} completed: devretmeden önce reopen et`);
        }
        const target = spec.owner == null ? '' : String(spec.owner).trim().slice(0, LIMITS.ownerChars);
        if (!target) {
          next.status = 'pending';
          next.owner = null;
          break;
        }
        assertReady(state.tasks, next);
        next.status = 'in_progress';
        next.owner = target;
        break;
      }
      case 'delete': {
        if (next.owner != null) assertOwner(next, by);
        const dependent = [...state.tasks.values()].find((t) => !t.deleted && t.id !== next.id && t.dependsOn.includes(next.id));
        if (dependent) {
          fail(ERROR_CODES.HAS_DEPENDENTS, `görev ${next.id} hâlâ ${dependent.id} görevini bloke ediyor: önce bağımlıyı bitir/sil`);
        }
        next.deleted = true;
        next.deletedAt = cfg.now();
        break;
      }
      default:
        // ACTIONS kapalı bir küme; buraya düşmek ancak kod hatasıdır.
        fail(ERROR_CODES.INVALID_ARGUMENT, `desteklenmeyen eylem: ${action}`);
    }
    const at = cfg.now();
    const task = Object.assign(cloneTask(next), { revision: next.revision + 1, updatedAt: at });
    const after = new Map(state.tasks);
    after.set(task.id, task);
    assertDag(after);
    state.tasks = after;
    appendEvent(cfg, { v: FORMAT, type: TASK_EVENT, at, by, action, task: cloneTask(task) });
    maybeCompact(cfg, state);
    return view(task);
  }

  // state — panel/denetim için tam durum: tombstone'lar DAHİL (tarih korunur)
  // ve sınırlar. Aktif liste isteyen `list()` kullanır.
  function state() {
    const current = readState(cfg);
    return {
      tasks: [...current.tasks.values()].sort(sortByNumber).map(view),
      limits: limits(),
    };
  }

  return {
    workspace: root,
    create,
    get,
    list,
    update,
    state,
    limits,
    paths: () => ({ dir: cfg.dir, file: cfg.file }),
  };
}

module.exports = {
  FORMAT,
  SNAPSHOT_BYTES,
  LIMITS,
  STATUSES,
  ACTIONS,
  ERROR_CODES,
  TeamBoardError,
  createBoard,
  // Saf yardımcılar: araç katmanı, paneller ve kapılar aynı karşılaştırmayı
  // ikinci kez yazmasın diye dışa açılır (test edilebilirlik).
  normalizeScope,
  scopeOverlap,
};
