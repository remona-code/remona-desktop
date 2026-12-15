// reMona — PLAN GRAFİĞİ (SAF, BAĞIMLILIKSIZ).
//
// D01 "Paralel iş grafiğini yürüt" (REMONA-PLAN.md §11 D01) için plan modeli,
// doğrulama ve deterministik sıralama. Dosya yalnız veriyle çalışır: saat,
// rastgelelik, dosya sistemi, ağ ve Electron YOKTUR. Aynı plan her zaman aynı
// normalize biçimi, aynı toplam sırayı ve aynı hazır kümesini üretir.
//
// PLAN MODELİ
//   { nodes: [{ id, task, dependsOn: [id...], writeScope: [yol...],
//               agent?, model? }, ...] }
//
// KURALLAR (tek yerde; plan §05 "Paralel yürütme" ile uyumlu):
//   · boş plan reddedilir; düğüm kimliği benzersiz ve güvenli olmalıdır,
//   · bağımlılık var olan bir düğümü göstermeli, kendine dönmemeli ve grafik
//     DÖNGÜSÜZ olmalıdır (döngü hatası DÖNGÜ YOLUNU taşır),
//   · writeScope çalışma alanına göreli POSIX yoldur; mutlak yol, `..`
//     kaçışı, boş öğe ve joker (tek başına `*` hariç) reddedilir,
//   · normalizasyon deterministiktir: düğümler kimliğe, bağımlılıklar ve
//     yazma kapsamları kendi içlerinde sıralanır; tekrarlar tekilleşir.
//
// API
//   validate(plan)        → { ok:true, plan } | { ok:false, error }
//   order(plan)           → deterministik topolojik sıra (id'ye göre eşitlik
//                           bozulur; hazır düğümler arasında EN KÜÇÜK id önce)
//   ready(plan, doneSet)  → bağımlılıkları tamamlanmış, henüz bitmemiş id'ler
//   descendants(plan,id)  → id'ye (dolaylı) bağımlı TÜM düğümler
//   blockedBy(plan)       → { id: [dolaylı bağımlılıklar] } — descendants'ın
//                           tersi: bir düğümün başlaması için bitmesi gereken
//                           TÜM atalar (doğrudan bağımlılıklar düğümde durur)
//   scopeOverlap(a,b)     → iki yazma kapsamı çakışıyor mu
//
// `validate` FIRLATMAZ; sıra/hazır/torun sorguları geçersiz planda TİPLİ
// `PlanGraphError` fırlatır. D02/D03 bu modülü pano (team-board) ve yürütücü
// (plan-runner) arasında ortak sözleşme olarak kullanacak.
'use strict';

const LIMITS = Object.freeze({
  maxNodes: 256,
  idChars: 120,
  taskChars: 4000,
  dependsOnMax: 32,
  writeScopeMax: 64,
  scopeChars: 200,
});

// Görev durum makinesiyle (shared/task-state.js) aynı dar kimlik deseni:
// `__proto__` gibi anahtarlar nesne sözlüklerine sızamaz.
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:@#-]{0,119}$/;

const ERROR_CODES = Object.freeze({
  INVALID: 'PLAN_INVALID',
  EMPTY: 'PLAN_EMPTY',
  NODE_INVALID: 'PLAN_NODE_INVALID',
  BAD_ID: 'PLAN_BAD_ID',
  DUPLICATE_ID: 'PLAN_DUPLICATE_ID',
  BAD_DEP: 'PLAN_BAD_DEP',
  UNKNOWN_DEP: 'PLAN_UNKNOWN_DEP',
  SELF_DEP: 'PLAN_SELF_DEP',
  CYCLE: 'PLAN_CYCLE',
  BAD_WRITE_SCOPE: 'PLAN_BAD_WRITE_SCOPE',
  LIMIT: 'PLAN_LIMIT',
});

// PlanGraphError — çağıranın metne bakmadan karar vermesi için `code`; döngü
// reddinde `cycle` (ör. ['a','b','c','a']) ve ilgili alan `field`.
class PlanGraphError extends Error {
  constructor(code, message, extra) {
    super(message);
    this.name = 'PlanGraphError';
    this.code = code;
    if (extra && typeof extra === 'object') {
      for (const k of Object.keys(extra)) {
        if (extra[k] !== undefined) this[k] = extra[k];
      }
    }
  }
}

function fail(code, message, extra) {
  throw new PlanGraphError(code, message, extra);
}

function textOf(value, max) {
  const s = value == null ? '' : String(value);
  return s.length > max ? s.slice(0, max) : s;
}

function hasControlChars(s) {
  return /[\u0000-\u001f\u007f]/.test(s);
}

// ── yazma kapsamı ───────────────────────────────────────────────────────────

// normalizeScope — karşılaştırma biçimi: çalışma alanına göreli, POSIX
// ayırıcı, başta `./` ve sonda `/` yok. `*` tüm çalışma alanıdır (team-board
// ve collab ile aynı anlam). Mutlak yol ve `..` kaçışı REDDEDİLİR: plan,
// çalışma alanı dışına yazma niyeti taşıyamaz.
function normalizeScope(raw) {
  if (typeof raw !== 'string') {
    fail(ERROR_CODES.BAD_WRITE_SCOPE, 'writeScope öğeleri metin olmalı', { field: 'writeScope' });
  }
  let s = raw.trim();
  if (!s) fail(ERROR_CODES.BAD_WRITE_SCOPE, 'writeScope boş yol içeremez', { field: 'writeScope' });
  if (hasControlChars(s)) {
    fail(ERROR_CODES.BAD_WRITE_SCOPE, 'writeScope denetim karakteri içeremez', { field: 'writeScope' });
  }
  if (s === '*') return '*';
  if (s.includes('*') || s.includes('?')) {
    fail(ERROR_CODES.BAD_WRITE_SCOPE, 'joker yalnız tek başına `*` olabilir', { field: 'writeScope' });
  }
  s = s.replace(/\\/g, '/');
  if (s.startsWith('//') || s.startsWith('/') || /^[A-Za-z]:/.test(s)) {
    fail(ERROR_CODES.BAD_WRITE_SCOPE, `mutlak yol reddedilir: ${s}`, { field: 'writeScope' });
  }
  while (s.startsWith('./')) s = s.slice(2);
  while (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  if (!s || s === '.') {
    fail(ERROR_CODES.BAD_WRITE_SCOPE, 'writeScope geçersiz yol', { field: 'writeScope' });
  }
  const parts = s.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) {
    fail(ERROR_CODES.BAD_WRITE_SCOPE, `writeScope kaçış/boş parça içeremez: ${s}`, { field: 'writeScope' });
  }
  if (s.length > LIMITS.scopeChars) {
    fail(ERROR_CODES.LIMIT, `writeScope yolu en çok ${LIMITS.scopeChars} karakter olabilir`, { field: 'writeScope' });
  }
  return s;
}

// scopeOverlap — tam eşleşme, dizin kapsama (`src` ⊇ `src/app.js`) ve `*`
// çakışır sayılır. KARŞILAŞTIRMA KÜÇÜK HARFE İNDİRGENİR: Windows'ta
// `Src/App.js` ile `src/app.js` aynı dosyadır; serileştirme güvenli tarafta
// kalır. Boş kapsam (salt okuma) hiçbir şeyle çakışmaz. Geçersiz yol `false`.
function scopeOverlap(a, b) {
  const x = scopeOrEmpty(a);
  const y = scopeOrEmpty(b);
  if (!x || !y) return false;
  if (x === '*' || y === '*') return true;
  const xl = x.toLowerCase();
  const yl = y.toLowerCase();
  return xl === yl || xl.startsWith(yl + '/') || yl.startsWith(xl + '/');
}

function scopeOrEmpty(raw) {
  try {
    return normalizeScope(raw);
  } catch {
    return '';
  }
}

// scopesOverlap — iki KAPSAM LİSTESİNDEN en az bir çift çakışıyor mu.
function scopesOverlap(a, b) {
  const xs = Array.isArray(a) ? a : [];
  const ys = Array.isArray(b) ? b : [];
  for (const x of xs) {
    for (const y of ys) {
      if (scopeOverlap(x, y)) return true;
    }
  }
  return false;
}

// ── düğüm doğrulama / normalizasyon ─────────────────────────────────────────

function normalizeId(raw, where) {
  if (typeof raw !== 'string') {
    fail(ERROR_CODES.NODE_INVALID, `${where}: id metin olmalı`, { field: 'id' });
  }
  const id = raw.trim();
  if (!id) fail(ERROR_CODES.BAD_ID, `${where}: id boş olamaz`, { field: 'id' });
  if (id.length > LIMITS.idChars || !SAFE_ID.test(id)) {
    fail(ERROR_CODES.BAD_ID,
      `${where}: geçersiz id "${textOf(id, 60)}" — 1-${LIMITS.idChars} karakter, [A-Za-z0-9] ile başlar; [A-Za-z0-9._:@#-]`,
      { field: 'id' });
  }
  return id;
}

function normalizeDepends(raw, selfId, where) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) {
    fail(ERROR_CODES.BAD_DEP, `${where}: dependsOn dizi olmalı`, { field: 'dependsOn' });
  }
  if (raw.length > LIMITS.dependsOnMax) {
    fail(ERROR_CODES.LIMIT, `${where}: dependsOn en çok ${LIMITS.dependsOnMax} öğe olabilir`, { field: 'dependsOn' });
  }
  const out = [];
  const seen = new Set();
  for (const value of raw) {
    if (typeof value !== 'string') {
      fail(ERROR_CODES.BAD_DEP, `${where}: bağımlılık kimliği metin olmalı`, { field: 'dependsOn' });
    }
    const dep = value.trim();
    if (!dep) fail(ERROR_CODES.BAD_DEP, `${where}: bağımlılık kimliği boş olamaz`, { field: 'dependsOn' });
    if (hasControlChars(dep)) {
      fail(ERROR_CODES.BAD_DEP, `${where}: bağımlılık denetim karakteri içeremez`, { field: 'dependsOn' });
    }
    if (dep === selfId) {
      fail(ERROR_CODES.SELF_DEP, `${where}: düğüm kendine bağımlı olamaz (${selfId})`, { field: 'dependsOn' });
    }
    if (seen.has(dep)) continue;
    seen.add(dep);
    out.push(dep);
  }
  return out.sort();
}

function normalizeScopes(raw, where) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) {
    fail(ERROR_CODES.BAD_WRITE_SCOPE, `${where}: writeScope dizi olmalı`, { field: 'writeScope' });
  }
  if (raw.length > LIMITS.writeScopeMax) {
    fail(ERROR_CODES.LIMIT, `${where}: writeScope en çok ${LIMITS.writeScopeMax} yol olabilir`, { field: 'writeScope' });
  }
  const out = [];
  const seen = new Set();
  for (const value of raw) {
    const scope = normalizeScope(value);
    if (seen.has(scope)) continue;
    seen.add(scope);
    out.push(scope);
  }
  return out.sort();
}

function optionalText(raw, field, max, where) {
  if (raw == null) return '';
  if (typeof raw !== 'string') {
    fail(ERROR_CODES.NODE_INVALID, `${where}: ${field} metin olmalı`, { field });
  }
  const s = raw.trim();
  if (s.length > max) {
    fail(ERROR_CODES.LIMIT, `${where}: ${field} en çok ${max} karakter olabilir`, { field });
  }
  return s;
}

function normalizeNode(raw, index) {
  const where = `nodes[${index}]`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    fail(ERROR_CODES.NODE_INVALID, `${where}: düğüm nesne olmalı`, { field: where });
  }
  const id = normalizeId(raw.id, where);
  // `task` koşucunun ilerlemesi için zorunlu DEĞİLDİR (yalnız insan okur
  // metindir); verilirse metin olmalı ve kırpılır.
  if (raw.task != null && typeof raw.task !== 'string') {
    fail(ERROR_CODES.NODE_INVALID, `${where}: task metin olmalı`, { field: 'task' });
  }
  const task = textOf(raw.task == null ? '' : raw.task.trim(), LIMITS.taskChars);
  const dependsOn = normalizeDepends(raw.dependsOn, id, where);
  const writeScope = normalizeScopes(raw.writeScope, where);
  const agent = optionalText(raw.agent, 'agent', 120, where);
  const model = optionalText(raw.model, 'model', 200, where);
  const node = { id, task, dependsOn, writeScope };
  if (agent) node.agent = agent;
  if (model) node.model = model;
  return node;
}

function compareId(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizePlan(raw) {
  const nodes = raw.nodes.map(normalizeNode);
  nodes.sort((a, b) => compareId(a.id, b.id));
  for (let i = 1; i < nodes.length; i += 1) {
    if (nodes[i - 1].id === nodes[i].id) {
      fail(ERROR_CODES.DUPLICATE_ID, `düğüm kimliği tekrar ediyor: ${nodes[i].id}`,
        { field: 'id', duplicateId: nodes[i].id });
    }
  }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const node of nodes) {
    for (const dep of node.dependsOn) {
      if (!byId.has(dep)) {
        fail(ERROR_CODES.UNKNOWN_DEP, `düğüm ${node.id}: bilinmeyen bağımlılık ${dep}`,
          { field: 'dependsOn', nodeId: node.id, dependencyId: dep });
      }
    }
  }
  return { nodes };
}

// ── döngü ───────────────────────────────────────────────────────────────────

// findCycle — beyaz/gri/siyah DFS. Döngü bulunursa KAPALI yolu döndürür:
// ['a','b','c','a']. Düğümler ve bağımlılıklar sıralı gezildiği için aynı
// grafik her zaman aynı yolu verir.
function findCycle(nodes) {
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map();
  const stack = [];
  const pos = new Map();
  let cycle = null;
  const visit = (id) => {
    if (cycle) return true;
    const state = color.get(id) || WHITE;
    if (state === GRAY) {
      const start = pos.get(id);
      cycle = stack.slice(start).concat(id);
      return true;
    }
    if (state === BLACK) return false;
    color.set(id, GRAY);
    pos.set(id, stack.length);
    stack.push(id);
    for (const dep of nodes.get(id).dependsOn) {
      if (visit(dep)) return true;
    }
    stack.pop();
    pos.delete(id);
    color.set(id, BLACK);
    return false;
  };
  for (const node of nodes.values()) {
    if (visit(node.id)) break;
  }
  return cycle;
}

// ── doğrulama ───────────────────────────────────────────────────────────────

function validate(plan) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
    return {
      ok: false,
      error: new PlanGraphError(ERROR_CODES.INVALID, 'plan bir nesne olmalı ({ nodes: [...] })',
        { field: 'plan' }),
    };
  }
  if (!Array.isArray(plan.nodes)) {
    return {
      ok: false,
      error: new PlanGraphError(ERROR_CODES.INVALID, 'plan.nodes bir dizi olmalı', { field: 'nodes' }),
    };
  }
  if (plan.nodes.length === 0) {
    return {
      ok: false,
      error: new PlanGraphError(ERROR_CODES.EMPTY, 'boş plan yürütülemez', { field: 'nodes' }),
    };
  }
  if (plan.nodes.length > LIMITS.maxNodes) {
    return {
      ok: false,
      error: new PlanGraphError(ERROR_CODES.LIMIT,
        `plan en çok ${LIMITS.maxNodes} düğüm olabilir (verilen: ${plan.nodes.length})`, { field: 'nodes' }),
    };
  }
  let normalized;
  try {
    normalized = normalizePlan(plan);
  } catch (e) {
    return {
      ok: false,
      error: e instanceof PlanGraphError
        ? e
        : new PlanGraphError(ERROR_CODES.INVALID, `plan doğrulanamadı: ${String((e && e.message) || e)}`),
    };
  }
  const byId = new Map(normalized.nodes.map((n) => [n.id, n]));
  const cycle = findCycle(byId);
  if (cycle) {
    return {
      ok: false,
      error: new PlanGraphError(ERROR_CODES.CYCLE,
        `plan bağımlılıklarında döngü var: ${cycle.join(' -> ')}`,
        { field: 'dependsOn', cycle }),
    };
  }
  return { ok: true, plan: normalized };
}

function ensure(plan) {
  const v = validate(plan);
  if (!v.ok) throw v.error;
  return v.plan;
}

// ── türetilmiş sorgular ─────────────────────────────────────────────────────

// topoOrder — Kahn; her adımda HAZIR düğümlerin EN KÜÇÜK id'si seçilir.
// Girdi sırası sonucu değiştirmez (normalizasyon zaten sıralıdır).
function topoOrder(plan) {
  const nodes = plan.nodes;
  const placed = new Set();
  const out = [];
  while (out.length < nodes.length) {
    let pick = '';
    for (const node of nodes) {
      if (placed.has(node.id)) continue;
      let readyNow = true;
      for (const dep of node.dependsOn) {
        if (!placed.has(dep)) { readyNow = false; break; }
      }
      if (readyNow) { pick = node.id; break; }
    }
    if (!pick) {
      // Doğrulanmış plana buraya düşmemeli; savunma olarak açık hata.
      throw new PlanGraphError(ERROR_CODES.CYCLE, 'plan sıralanamadı: bağımlılık döngüsü');
    }
    out.push(pick);
    placed.add(pick);
  }
  return out;
}

function order(plan) {
  return topoOrder(ensure(plan));
}

function toDoneSet(doneSet) {
  if (doneSet instanceof Set) return doneSet;
  if (Array.isArray(doneSet)) return new Set(doneSet);
  if (doneSet && typeof doneSet === 'object') return new Set(Object.keys(doneSet));
  return new Set();
}

// ready — bağımlılıklarının TAMAMI doneSet içinde olan ve kendisi henüz
// bitmemiş düğümler. Dönen liste id'ye göre sıralıdır.
function ready(plan, doneSet) {
  const norm = ensure(plan);
  const done = toDoneSet(doneSet);
  return norm.nodes
    .filter((n) => !done.has(n.id) && n.dependsOn.every((dep) => done.has(dep)))
    .map((n) => n.id);
}

// descendants — id'ye doğrudan ya da dolaylı bağımlı düğümler (id hariç).
// Bilinmeyen id için boş liste. Sonuç deterministik (id sıralı).
function descendants(plan, id) {
  const norm = ensure(plan);
  const target = String(id == null ? '' : id);
  const children = new Map(norm.nodes.map((n) => [n.id, []]));
  for (const node of norm.nodes) {
    for (const dep of node.dependsOn) {
      if (children.has(dep)) children.get(dep).push(node.id);
    }
  }
  for (const list of children.values()) list.sort(compareId);
  const out = new Set();
  const queue = [target];
  while (queue.length) {
    const cur = queue.shift();
    for (const child of children.get(cur) || []) {
      if (out.has(child)) continue;
      out.add(child);
      queue.push(child);
    }
  }
  out.delete(target);
  return [...out].sort(compareId);
}

// blockedBy — her düğüm için DOLAYLI bağımlılıklar (tüm atalar, sıralı).
// `descendants` ile simetriktir: bir düğüm başlamadan önce hangi düğümlerin
// (doğrudan ya da dolaylı) bittiğini söyler. Çalışma anındaki "hangi ata
// yüzünden engellendi" bilgisi plan-runner'ın sonuç kaydındadır.
function blockedBy(plan) {
  const norm = ensure(plan);
  const byId = new Map(norm.nodes.map((n) => [n.id, n]));
  const memo = new Map();
  const ancestorsOf = (id) => {
    if (memo.has(id)) return memo.get(id);
    const out = new Set();
    for (const dep of byId.get(id).dependsOn) {
      out.add(dep);
      for (const anc of ancestorsOf(dep)) out.add(anc);
    }
    const list = [...out].sort(compareId);
    memo.set(id, list);
    return list;
  };
  const out = {};
  for (const node of norm.nodes) out[node.id] = ancestorsOf(node.id).slice();
  return out;
}

module.exports = {
  LIMITS,
  ERROR_CODES,
  PlanGraphError,
  validate,
  order,
  ready,
  descendants,
  blockedBy,
  normalizeScope,
  scopeOverlap,
  scopesOverlap,
};
