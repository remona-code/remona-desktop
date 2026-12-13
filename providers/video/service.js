// reMona — video proje defteri + render kuyruğu (ana süreç tarafı).
//
// Neden TEK eşzamanlı iş: her render kendi Chrome'unu açar ve CPU'yu doyurur.
// İki render'ı paralel koşturmak ikisini de yavaşlatır, ilerleme çubuklarını
// anlamsızlaştırır ve 8 GB'lık makinelerde kare yakalama'yı düşürür.
//
// Neden çıktı adını SERVİS üretiyor: çağıran (arayüz ya da MODEL) bir yol
// seçerse `..` ile çalışma alanı dışına yazdırabilir. İstek yalnız "ne"
// söyler (proje, tip, codec); "nereye" servisin kararıdır.
//
// Doğrulama ZORUNLU ve tek kaynak: `video/src/schema.ts`. Arayüz de
// doğruluyor ama buradaki kapı kapanmıyor — ajan araçları arayüzü atlayarak
// doğrudan buraya geliyor.
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const paths = require('./paths');
const { createWorkerHost } = require('./worker-host');
const panel = require('./server');
const storyboard = require('./storyboard');
// Panel kökü: `player-dist` derlemesi — UYGULAMA dizininde. `videoRoot()`
// veri dizinidir (userData), bu yüzden burada KULLANILMAZ; kök `paths.playerDistDir`.
function panelRoot(opts) {
  return paths.playerDistDir(opts);
}
const KEEP_OUTPUTS = 30;
const MAX_QUEUE = 24;
let cachedSchema;
function schema() {
  if (cachedSchema) return cachedSchema;
  const candidates = [
    // `tsc -p tsconfig.node.json` (rootDir: src) `src/schema.ts`'i
    // `.node-build/schema.js` olarak üretir; `lib/` altındakiler timing/theme.
    path.join(__dirname, '..', '..', 'video', '.node-build', 'schema.js'),
    path.join(__dirname, '..', '..', 'video', '.node-build', 'lib', 'schema.js'),
    path.join(__dirname, '..', '..', 'video', 'schema.cjs'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      // eslint-disable-next-line global-require, import/no-dynamic-require
      cachedSchema = require(c);
      return cachedSchema;
    }
  }
  throw new Error('video şeması derlenmemiş — `npm run video:schema` çalıştırılmalı');
}
function createVideoService(options) {
  const o = options || {};
  const workspaceRoot = o.workspaceRoot;
  if (!workspaceRoot) throw new Error('workspaceRoot gerekli');
  const dataOpts = o.dataOpts || {};
  const host = o.host || createWorkerHost();
  const emit = typeof o.onEvent === 'function' ? o.onEvent : () => {};
  const isPackaged = o.isPackaged === true;
  const resourcesPath = o.resourcesPath;
  const jobs = new Map();
  let running = null;
  let seq = 0;
  let disposed = false;
  function dirs() {
    return paths.ensureDirs(dataOpts);
  }
  function packagedOpts() {
    return { isPackaged, resourcesPath, repoRoot: o.repoRoot };
  }
  // ──────────────────────────────────────────────────────── doğrulama ----
  function validate(project) {
    const { validateProject } = schema();
    return validateProject(project);
  }
  function assertValid(project) {
    const r = validate(project);
    if (!r.ok) {
      const msg = r.errors.slice(0, 3).map((e) => `${e.path}: ${e.message}`).join(' · ');
      const err = new Error(`proje geçersiz — ${msg}`);
      err.issues = r.errors;
      throw err;
    }
    return r;
  }
  // ────────────────────────────────────────────────────────── projeler ----
  async function projects() {
    const root = paths.projectsRoot(workspaceRoot);
    let names = [];
    try {
      names = await fsp.readdir(root);
    } catch {
      return [];
    }
    // Ayar sözleşmesinin tek kaynağı şemadır; derleme yoksa liste yine çalışır
    // (yalnız ayar alanları boş kalır) — panelin proje listesi hiç açılmaz
    // olmasın.
    let S = null;
    try { S = schema(); } catch { /* derleme yok: ayar alanları boş */ }
    const DEFAULTS = (S && S.DEFAULT_SETTINGS) ? S.DEFAULT_SETTINGS : {};
    const out = [];
    for (const name of names) {
      if (!paths.isValidId(name)) continue;
      const file = paths.projectFile(workspaceRoot, name);
      try {
        const stat = await fsp.stat(file);
        const raw = await fsp.readFile(file, 'utf8');
        const project = JSON.parse(raw);
        const summary = project && project.meta ? project.meta.title : name;
        const settings = (project && project.settings) || {};
        const meta = (project && project.meta) || {};
        const fps = Number(meta.fps) > 0 ? Number(meta.fps) : 30;
        // Toplam kare, sahne sürelerinin toplamıdır (şema kuralı: kesintisiz).
        const frames = Array.isArray(project.scenes)
          ? project.scenes.reduce((total, s) => total + (Number(s && s.dur) || 0), 0)
          : 0;
        out.push({
          id: name,
          title: String(summary || name),
          scenes: Array.isArray(project.scenes) ? project.scenes.length : 0,
          updatedAt: stat.mtimeMs,
          // Video projesinin KENDİ sistemi: ayarlar projeyle birlikte yaşar.
          model: String(settings.model || ''),
          effort: String(settings.effort || ''),
          codec: String(settings.codec || DEFAULTS.codec || ''),
          quality: String(settings.quality || DEFAULTS.quality || ''),
          aspect: String(settings.aspect || DEFAULTS.aspect || ''),
          resolution: String(settings.resolution || DEFAULTS.resolution || ''),
          width: Number(meta.width) || 0,
          height: Number(meta.height) || 0,
          fps,
          frames,
          seconds: Math.round((frames / fps) * 10) / 10,
        });
      } catch { /* bozuk proje listede görünmesin, silinmesin */ }
    }
    out.sort((a, b) => b.updatedAt - a.updatedAt);
    return out;
  }
  async function readProject(id) {
    const file = paths.projectFile(workspaceRoot, id);
    const raw = await fsp.readFile(file, 'utf8');
    return JSON.parse(raw);
  }
  async function saveProject(id, project) {
    if (!paths.isValidId(id)) throw new Error(`geçersiz proje kimliği: ${id}`);
    if (project && typeof project === 'object') {
      // Kimlik dosya adından gelir; JSON'daki alan onunla çelişirse dosya adı
      // kazanır — aksi hâlde iki farklı kimlik aynı projeyi gösterirdi.
      project.id = id;
    }
    assertValid(project);
    const dir = paths.projectDir(workspaceRoot, id);
    await fsp.mkdir(dir, { recursive: true });
    const file = path.join(dir, 'project.json');
    // Atomik yazma: yarım kalan JSON bir sonraki açılışta "proje bozuk" olur.
    const tmp = `${file}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, `${JSON.stringify(project, null, 2)}\n`, 'utf8');
    await fsp.rename(tmp, file);
    return { id, file, warnings: validate(project).warnings };
  }
  async function deleteProject(id) {
    if (!paths.isValidId(id)) throw new Error(`geçersiz proje kimliği: ${id}`);
    const dir = paths.projectDir(workspaceRoot, id);
    // Proje kökü silinmez, yalnız bu projenin klasörü.
    if (dir === paths.projectsRoot(workspaceRoot)) throw new Error('kök silinemez');
    await fsp.rm(dir, { recursive: true, force: true });
    return { id };
  }
  // ─────────────────────────────────────────────────────── storyboard ----
  // Desen `reference/video taslak akışı`ten: pahalı adımdan (kare/video üretimi) ÖNCE
  // kararlı, okunabilir bir artefakt. Çekim listesi + kamera ağacı + süreklilik
  // raporu proje klasörüne yazılır; ajan kare almadan planı okuyabilir,
  // kullanıcı da dosyayı açıp bakabilir.
  //
  // Artefakt yazımı BAŞARISIZ olsa bile rapor döner: disk izni/kilit yüzünden
  // ajanın planı görememesi, olmayan bir hatayı oluyormuş gibi gösterirdi.
  async function storyboardFor(id) {
    if (!paths.isValidId(id)) throw new Error(`geçersiz proje kimliği: ${id}`);
    const project = await readProject(id);
    const doc = storyboard.buildStoryboard(project, {
      assetsDir: paths.assetsDir(workspaceRoot, id),
    });
    const markdown = storyboard.toMarkdown(doc);
    let written = null;
    try {
      const dir = paths.projectDir(workspaceRoot, id);
      await fsp.mkdir(dir, { recursive: true });
      const jsonFile = path.join(dir, 'storyboard.json');
      const mdFile = path.join(dir, 'storyboard.md');
      await fsp.writeFile(jsonFile, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
      await fsp.writeFile(mdFile, markdown, 'utf8');
      written = { json: jsonFile, markdown: mdFile };
    } catch { /* artefakt yazılamadı: rapor yine döner */ }
    return { doc, markdown, written };
  }
  // ───────────────────────────────────────────────────────────── durum ----
  function info() {
    const d = paths.ensureDirs(dataOpts);
    const schemaMod = (() => {
      try { return schema(); } catch { return null; }
    })();
    const browser = paths.browserExecutable(packagedOpts());
    const bundle = paths.bundleDir(packagedOpts());
    return {
      ok: Boolean(schemaMod),
      engine: 'remotion',
      // Paketlenmiş kurulumda tarayıcı yoksa ilk render internet ister;
      // arayüz bunu önceden söyleyebilsin diye ayrı alan.
      browser: isPackaged ? { packaged: Boolean(browser), path: browser || null } : { packaged: false, path: null },
      bundle: { path: bundle, exists: fs.existsSync(path.join(bundle, 'index.html')) },
      sceneTypes: schemaMod ? schemaMod.SCENE_TYPES : [],
      fps: schemaMod ? schemaMod.FPS_VALUES : [],
      // Yeni proje için başlangıç değeri ŞEMADAN gelir: arayüz kendi varsayılanını
      // uydursaydı doğrulamayı geçmeyen bir proje üretir, hatayı da kullanıcı
      // "Yeni proje"ye bastığında görürdü.
      defaultProject: schemaMod ? JSON.parse(JSON.stringify(schemaMod.DEFAULT_PROJECT)) : null,
      // Gelişmiş ayarlar menüsü: seçenek listeleri ve oran→piksel tablosu da
      // ŞEMADAN gelir. Panel kendi tablosunu yazsaydı iki kaynak ayrışırdı.
      defaults: schemaMod && schemaMod.DEFAULT_SETTINGS
        ? JSON.parse(JSON.stringify(schemaMod.DEFAULT_SETTINGS))
        : null,
      settings: schemaMod ? {
        keys: schemaMod.SETTINGS_KEYS || [],
        codecs: schemaMod.SETTING_CODECS || [],
        qualities: schemaMod.SETTING_QUALITY || [],
        aspects: schemaMod.ASPECTS || [],
        resolutions: schemaMod.RESOLUTIONS || [],
        dimensions: schemaMod.ASPECT_DIMENSIONS || {},
      } : null,
      outDir: d.out,
      stillsDir: d.stills,
      worker: host.status ? host.status() : null,
    };
  }
  // ────────────────────────────────────────────────────────── kuyruk ----
  function publicJob(job) {
    return {
      id: job.id,
      projectId: job.projectId,
      kind: job.kind,
      state: job.state,
      progress: job.progress,
      stage: job.stage,
      codec: job.codec,
      quality: job.quality || '',
      scale: job.scale,
      outFile: job.state === 'done' ? job.outFile : null,
      error: job.error || null,
      createdAt: job.createdAt,
      endedAt: job.endedAt || null,
    };
  }
  function jobsList() {
    return [...jobs.values()].map(publicJob);
  }
  function activeJob() {
    return running ? publicJob(running) : null;
  }
  function next() {
    if (disposed || running) return;
    const job = [...jobs.values()].find((j) => j.state === 'queued');
    if (!job) return;
    running = job;
    job.state = 'rendering';
    emit({ type: 'progress', jobId: job.id, progress: 0, stage: 'starting' });
    host.start({
      id: job.id,
      kind: job.kind,
      compositionId: 'reMonaVideo',
      // Kompozisyonun prop adı `project` (Root.tsx: defaultProps={{project}}).
      // Ham projeyi geçmek sessiz bir hataydı: calculateMetadata props.project'i
      // bulamayınca Remotion VARSAYILAN projeyi kullanıyor, video 3 saniye
      // çıkıyordu (istenen 1 saniye yerine).
      inputProps: { project: job.inputProps },
      outFile: job.outFile,
      stillFrame: job.stillFrame,
      codec: job.codec,
      scale: job.scale,
      serveUrl: paths.bundleDir(packagedOpts()),
      browserExecutable: paths.browserExecutable(packagedOpts()),
      binariesDirectory: paths.binariesDirectory(packagedOpts()),
    }, {
      onProgress: (m) => {
        job.progress = Number(m.progress) || 0;
        job.stage = m.stage || 'rendering';
        emit({ type: 'progress', jobId: job.id, progress: job.progress, stage: job.stage, pid: m.pid ?? null });
      },
    }).then((res) => {
      job.state = 'done';
      job.progress = 1;
      job.outFile = res.outFile;
      job.bytes = res.bytes;
      job.workerPid = res.pid;
      job.endedAt = Date.now();
      emit({
        type: 'done', jobId: job.id, outFile: res.outFile,
        bytes: res.bytes, kind: job.kind, pid: res.pid,
      });
    }).catch((err) => {
      job.state = err && err.cancelled ? 'cancelled' : 'failed';
      job.error = String((err && err.message) || err);
      job.endedAt = Date.now();
      emit({
        type: job.state === 'cancelled' ? 'cancelled' : 'error',
        jobId: job.id,
        message: job.error,
      });
    }).then(() => {
      running = null;
      prune();
      next();
    });
  }
  function enqueue(request) {
    const req = request || {};
    if (jobs.size >= MAX_QUEUE) throw new Error('render kuyruğu dolu');
    if (!paths.isValidId(req.projectId)) throw new Error(`geçersiz proje kimliği: ${req.projectId}`);
    const kind = req.kind === 'still' ? 'still' : 'render';
    const project = req.project || null;
    if (!project) {
      throw new Error('proje verisi gerekli (önce video:projectSave)');
    }
    assertValid(project);
    const d = dirs();
    const stillFrame = Math.max(0, Math.floor(Number(req.stillFrame) || 0));
    const codec = ['h264', 'vp9', 'gif'].includes(req.codec) ? req.codec : 'h264';
    // Kalite bir ÖLÇEK kararıdır, çıktı kalitesi vaadi değil: draft yarım
    // ölçekte hızlı önizleme üretir. Açık `scale` verilmişse o kazanır.
    const S = schema();
    const askedQuality = String(req.quality || '');
    const quality = (S.SETTING_QUALITY || []).includes(askedQuality) ? askedQuality : '';
    const scaleFromQuality = quality && typeof S.qualityScale === 'function' ? S.qualityScale(quality) : 1;
    const ext = codec === 'gif' ? 'gif' : codec === 'vp9' ? 'webm' : 'mp4';
    const outFile = kind === 'still'
      // Kare önizlemesi önbellektir: aynı kare aynı dosyaya yazılır, böylece
      // kaydırıcı her hareketinde diski büyütmez.
      ? path.join(d.stills, `${req.projectId}-f${stillFrame}.png`)
      : paths.outputFile(d.out, req.projectId, ext);
    const job = {
      id: `job_${++seq}`,
      projectId: req.projectId,
      kind,
      state: 'queued',
      progress: 0,
      stage: 'queued',
      outFile,
      inputProps: project,
      stillFrame: kind === 'still' ? stillFrame : undefined,
      codec,
      quality,
      scale: Number(req.scale) > 0 ? Number(req.scale) : scaleFromQuality,
      createdAt: Date.now(),
    };
    jobs.set(job.id, job);
    setImmediate(next);
    return publicJob(job);
  }
  function cancel(jobId) {
    const job = jobs.get(String(jobId));
    if (!job) return false;
    if (job.state === 'queued') {
      job.state = 'cancelled';
      job.endedAt = Date.now();
      emit({ type: 'cancelled', jobId: job.id, message: 'kuyruktan çıkarıldı' });
      prune();
      return true;
    }
    if (job.state === 'rendering' && running && running.id === job.id) {
      return host.cancel(job.id);
    }
    return false;
  }
  // ───────────────────────────────────────────────────────── temizlik ----
  function prune() {
    for (const [id, job] of jobs) {
      if (job.state === 'queued' || job.state === 'rendering') continue;
      if (jobs.size <= MAX_QUEUE / 2) break;
      jobs.delete(id);
    }
  }
  // Çıktılar sınırsız büyümesin: en yeni KEEP_OUTPUTS dosya kalır.
  async function cleanupOutputs(keep) {
    const limit = Number(keep) > 0 ? Number(keep) : KEEP_OUTPUTS;
    const d = dirs();
    let names = [];
    try {
      names = await fsp.readdir(d.out);
    } catch {
      return { removed: 0 };
    }
    const stats = [];
    for (const n of names) {
      const full = path.join(d.out, n);
      try {
        const s = await fsp.stat(full);
        if (s.isFile()) stats.push({ full, at: s.mtimeMs });
      } catch { /* yok say */ }
    }
    stats.sort((a, b) => b.at - a.at);
    let removed = 0;
    for (const s of stats.slice(limit)) {
      try { await fsp.unlink(s.full); removed += 1; } catch { /* kilitli dosya */ }
    }
    return { removed };
  }
  function dispose() {
    disposed = true;
    if (host.dispose) host.dispose();
  }
  // `video_render` aracı "bitene kadar bekle" der. Kuyruk asenkron olduğu için
  // sonuç olaylardan değil iş defterinden okunur: tek gerçek kaynak `jobs`.
  // Zaman aşımı bir hata değildir — iş hâlâ sürüyor olabilir, çağıran karar verir.
  function waitFor(jobId, opts) {
    const id = String(jobId || '');
    const limit = Math.max(1000, Number(opts && opts.timeoutMs) || 600000);
    const startedAt = Date.now();
    return new Promise((resolve) => {
      const tick = () => {
        const job = jobs.get(id);
        if (!job) return resolve({ ok: false, error: `iş bulunamadı: ${id}` });
        if (job.state === 'done') return resolve({ ok: true, job: publicJob(job) });
        if (job.state === 'failed' || job.state === 'cancelled') {
          return resolve({ ok: false, job: publicJob(job) });
        }
        if (Date.now() - startedAt > limit) {
          return resolve({ ok: false, timeout: true, job: publicJob(job) });
        }
        setTimeout(tick, 150);
      };
      tick();
    });
  }
  if (typeof host.onEvent === 'function') {
    host.onEvent((m) => {
      if (m && m.type === 'stderr') emit({ type: 'log', text: m.text });
    });
  }
  return {
    info,
    projects,
    readProject,
    saveProject,
    deleteProject,
    storyboard: storyboardFor,
    enqueue,
    cancel,
    jobs: jobsList,
    active: activeJob,
    waitFor,
    cleanupOutputs,
    validate,
    // `env` diye bir değişken YOK; kök, paket/geliştirme ayrımını `packagedOpts`
    // üzerinden `paths.videoRoot` çözer (canlı kapı bu satırı yakaladı:
    // ReferenceError → panel sunucusu hiç açılmıyordu, önizleme boş kalıyordu).
    panelStart: () => panel.startPanel({ root: panelRoot(packagedOpts()) }),
    panelStop: () => panel.stopPanel(),
    panelStatus: () => panel.panelStatus(),
    dispose,
  };
}
module.exports = { createVideoService, KEEP_OUTPUTS, MAX_QUEUE, panelRoot };
