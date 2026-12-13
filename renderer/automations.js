// Zamanlanmış görevler (saf katman; DOM'suz, test edilebilir).
//
// Görev = zamanı gelince masaüstünde YENİ bir sohbet/coder kaydı açıp istemi
// kendiliğinden gönderen tanım. Zamanlayıcı app.js'te 20 sn'lik nabızla
// dueTasks() sonucunu koşturur; burada yalnız zaman matematiği ve
// normalize/validasyon var.
//
// UI görevi:
//   { id, name, prompt, mode: 'chat'|'agent', model: '',
//     intervalMin: 30,          // tekrar: dakika (yalnız bu YA da dailyAt)
//     dailyAt: '09:00',         // günlük saat (yerel saat dilimi)
//     enabled, createdAt, lastRunAt: 0, nextRunAt: 0,
//     history: [{at, ok, durationMs, chatId, error}] }
(function (root) {
  'use strict';

  const MIN_INTERVAL = 5;        // dakika: daha sık görev kuyruğu boğar
  const HISTORY_MAX = 10;

  // İnterval ön ayarları: {dk, etiket}. dailyAt için ayrı seçenek UI'da.
  const INTERVALS = [
    { min: 15, label: '15 dakikada bir' },
    { min: 30, label: '30 dakikada bir' },
    { min: 60, label: '1 saatte bir' },
    { min: 180, label: '3 saatte bir' },
    { min: 360, label: '6 saatte bir' },
    { min: 720, label: '12 saatte bir' },
  ];

  function normalizeTask(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const intervalMin = Number(raw.intervalMin);
    const dailyAt = /^\d{2}:\d{2}$/.test(String(raw.dailyAt || '')) ? String(raw.dailyAt) : '';
    const t = {
      id: String(raw.id || ''),
      name: String(raw.name || '').trim().slice(0, 60),
      prompt: String(raw.prompt || '').trim().slice(0, 8000),
      mode: raw.mode === 'agent' ? 'agent' : 'chat',
      model: String(raw.model || '').slice(0, 200),
      projectId: String(raw.projectId || '').slice(0, 40),
      intervalMin: Number.isFinite(intervalMin) && intervalMin >= MIN_INTERVAL ? Math.round(intervalMin) : 0,
      dailyAt,
      enabled: raw.enabled !== false,
      createdAt: Number(raw.createdAt) || Date.now(),
      lastRunAt: Number(raw.lastRunAt) || 0,
      nextRunAt: Number(raw.nextRunAt) || 0,
      history: Array.isArray(raw.history) ? raw.history.slice(-HISTORY_MAX) : [],
    };
    if (!t.id || !t.name || !t.prompt) return null;
    if (!t.intervalMin && !t.dailyAt) return null;
    return t;
  }

  function normalizeList(raw) {
    const out = [];
    const seen = new Set();
    for (const t of Array.isArray(raw) ? raw : []) {
      const n = normalizeTask(t);
      if (!n || seen.has(n.id)) continue;
      seen.add(n.id);
      out.push(n);
    }
    return out;
  }

  // advance — fromTs'ten SONRAKİ tetik zamanı. İnterval görevi: fromTs +
  // aralık; günlük görev: sıradaki HH:MM (yerel saat; bugünün saati geçtiyse yarın).
  function advance(task, fromTs) {
    const base = Number(fromTs) || Date.now();
    if (task && task.intervalMin) return base + task.intervalMin * 60000;
    if (task && task.dailyAt) {
      const [h, m] = task.dailyAt.split(':').map((x) => parseInt(x, 10) || 0);
      const d = new Date(base);
      d.setHours(h, m, 0, 0);
      if (d.getTime() <= base) d.setDate(d.getDate() + 1);
      return d.getTime();
    }
    return 0;
  }

  // initialNextRun — yeni/etkinleştirilen görev ilk ne zaman koşar: şimdi +
  // aralık (kullanıcı "kaydet"e basınca sayaç başlar; hemen koşmaz).
  function initialNextRun(task, now) {
    return advance({ intervalMin: task.intervalMin, dailyAt: task.dailyAt }, Number(now) || Date.now());
  }

  function isDue(task, now) {
    if (!task || task.enabled === false) return false;
    const n = Number(task.nextRunAt) || 0;
    return n > 0 && (Number(now) || Date.now()) >= n;
  }

  function dueTasks(tasks, now) {
    return normalizeList(tasks).filter((t) => isDue(t, now));
  }

  // afterRun — koşu sonrası kayıt: lastRunAt/nextRunAt günceller, geçmişi
  // kırpıp döner (saf; çağıran persist eder).
  function afterRun(task, now, run) {
    const t = normalizeTask(task);
    if (!t) return null;
    const at = Number(now) || Date.now();
    t.lastRunAt = at;
    t.nextRunAt = advance(t, at);
    t.history = [...(t.history || []), {
      at, ok: !!(run && run.ok), durationMs: Number(run && run.durationMs) || 0,
      chatId: String((run && run.chatId) || ''), error: String((run && run.error) || '').slice(0, 200),
    }].slice(-HISTORY_MAX);
    return t;
  }

  // groupTasks — görevleri bağlı oldukları projeye göre gruplar (saf; UI
  // çizimi bu sıraya güvenir). Dönen dizi: [{ id, name, tasks }].
  // Sıra: verilen `projects` sırası, en sonda projesiz grubu (id '').
  // Silinmiş projeye bağlı kalmış görev projesiz sayılır (kendini onarır);
  // boş proje grubu çizilmez.
  function groupTasks(tasks, projects) {
    const projs = (Array.isArray(projects) ? projects : [])
      .map((p) => ({ id: String((p && p.id) || ''), name: String((p && p.name) || '') }))
      .filter((p) => p.id);
    const groups = projs.map((p) => ({ id: p.id, name: p.name, tasks: [] }));
    const index = new Map(groups.map((g) => [g.id, g]));
    const loose = { id: '', name: '', tasks: [] };
    for (const t of normalizeList(tasks)) {
      const g = (t.projectId ? index.get(t.projectId) : null) || loose;
      g.tasks.push(t);
    }
    const out = groups.filter((g) => g.tasks.length);
    if (loose.tasks.length) out.push(loose);
    return out;
  }

  function historyLine(h) {
    const d = new Date(h.at);
    const p = (x) => String(x).padStart(2, '0');
    return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  const api = { MIN_INTERVAL, HISTORY_MAX, INTERVALS, normalizeTask, normalizeList, advance, initialNextRun, isDue, dueTasks, afterRun, groupTasks, historyLine };
  if (root) root.RemonaAutomations = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);
