// renderer/computer.js — "bilgisayar kontrol ediliyor" yüzeyi.
//
// Bu modül ajanın masaüstünü fiilen sürerken olup biteni kullanıcıya GÖSTERİR
// ve denetimi anında geri vermesini sağlar. Dört parçadan oluşur:
//   1) `derive()` — SAF görünüm modeli. Durum + olaydan bant metnine karar
//      verir; DOM bilmez, Node'da doğrudan sınanır (tools/computer-live-check).
//   2) Bant — besteci üstünde, "Bilgisayar kontrol ediliyor" yazısıyla canlı
//      eylemi, geçen süreyi ve "Durdur" düğmesini gösterir.
//   3) Panel — eylem günlüğü, kare önizlemesi ve geri alma/yeniden açma.
//   4) İşaret katmanı — karenin ÜSTÜNDE, ajanın nereye dokunduğunu gösteren
//      geometri. `mapPoint`/`marksFor` SAF'tır: verilen ekran noktasının kare
//      üzerindeki yerini yüzde olarak hesaplar, DOM'a dokunmaz.
//
// KOORDİNAT SÖZLEŞMESİ (bu dosyanın en kritik kuralı):
// Kare, sanal ekranın bir BÖLGESİDİR ve kökeni 0,0 olmak zorunda değildir
// (ikinci monitör solda/üstte olabilir; negatif x/y). İşaret katmanı bu yüzden
// noktaları piksele ÇEVİRMEZ: SVG'nin `viewBox`'ı doğrudan "region.x region.y
// region.width region.height" olur, yani çizim birimleri FİZİKSEL EKRAN
// pikselidir. Böylece tıklama koordinatı ile çizilen işaret aynı uzayda durur
// ve yuvarlama/letterbox kayması olmaz.
//
// Neden ayrı dosya: app.js 13 bin satırlık bir IIFE; bu yüzey kendi
// dosyasında, kendi DOM'unu kendisi kurar (browser.js'in çerez sekmesi deseni).
// Böylece modül app.js'in yüklenme sırasından da bağımsız çalışır.
(function () {
  'use strict';

  // Son eylemden bu kadar süre geçene kadar bant "oldu" diye görünür. Eylem
  // araları model düşünmesiyle dolar; 8 sn hem fark edilir hem de ekranda
  // sürekli titremez.
  const LINGER_MS = 8000;
  const PREVIEW_MIN_GAP_MS = 1000;
  const MAX_ROWS = 60;
  // Kare üzerinde tutulan son işaret sayısı: geçmiş izi faydalı, tamamı gürültü.
  const MAX_MARKS = 6;
  // Sahne yüksekliği tavanı. Geniş/dikey ekranda kare paneli boğmamalı; en-boy
  // oranı korunur (letterbox YOK, bkz. layoutStage).
  const STAGE_MAX_H = 260;

  // derive — SAF. `st` = computer:status yükü, `now` = Date.now().
  // Dört hâl vardır ve aralarındaki geçişler tek yerde yazılıdır:
  //   hidden  → kapı kapalı, hiçbir şey gösterilmez
  //   live    → şu an bir eylem sürüyor ("bilgisayar kontrol ediliyor")
  //   recent  → az önce bitti, izi sürüyor
  //   idle    → kapı açık ama ajan dokunmuyor
  //   revoked → kullanıcı geri aldı, kalıcı uyarı
  function derive(st, now) {
    const s = st && typeof st === 'object' ? st : {};
    const enabled = s.enabled === true;
    const revoked = s.revoked === true;
    const active = s.active && s.active.phase === 'start' ? s.active : null;
    const last = s.last && typeof s.last === 'object' ? s.last : null;
    const count = Number(s.count) || 0;

    const base = {
      mode: 'hidden',
      title: '',
      detail: '',
      elapsedMs: 0,
      count,
      enabled,
      revoked,
      supported: s.supported === true,
      canStop: false,
      canResume: false,
      lastError: '',
    };

    if (revoked) {
      base.mode = 'revoked';
      base.title = 'Bilgisayar denetimi durduruldu';
      base.detail = s.lastError || 'Ajan artık ekrana, fareye ya da klavyeye dokunamaz.';
      base.canResume = enabled === false;
      return base;
    }

    if (active) {
      base.mode = 'live';
      base.title = 'Bilgisayar kontrol ediliyor';
      base.detail = active.detail ? active.label + ' — ' + active.detail : String(active.label || '');
      base.elapsedMs = Math.max(0, now - (Number(active.at) || now));
      base.canStop = enabled;
      return base;
    }

    if (enabled) {
      base.canStop = true;
      if (last && now - (Number(last.at) || 0) < LINGER_MS) {
        base.mode = 'recent';
        base.title = 'Bilgisayar kullanımı açık';
        const tail = last.error ? 'hata: ' + last.error : last.detail || '';
        base.detail = tail ? String(last.label || '') + ' — ' + tail : '';
      } else {
        base.mode = 'idle';
        base.title = 'Bilgisayar kullanımı açık';
        base.detail = 'ajan dokunmuyor';
      }
      return base;
    }

    return base;
  }

  // ── geometri (SAF) ──────────────────────────────────────────────────────
  // Bu üç fonksiyon DOM bilmez: kapılar Node'da doğrudan çağırır.

  function num(v, d) {
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
  }

  // normRegion — eksik/bozuk kare geometrisini güvenli hâle getirir.
  // `width/height` yoksa kare kullanılamaz: null döner (uydurma yok).
  function normRegion(r) {
    if (!r || typeof r !== 'object') return null;
    const width = num(r.width, 0);
    const height = num(r.height, 0);
    if (!(width > 0) || !(height > 0)) return null;
    return { x: num(r.x, 0), y: num(r.y, 0), width, height };
  }

  // mapPoint — EKRAN uzayındaki bir noktanın kare içindeki yüzdesi.
  // `inside` yanlışsa nokta yakalanan bölgenin DIŞINDADIR (başka monitör,
  // kırpılmış bölge) ve işaret katmanı onu kenara yaslayıp "dışarıda" der;
  // sessizce yutmak, kullanıcıya yalan bir konum göstermek olurdu.
  function mapPoint(p, region) {
    const r = normRegion(region);
    const x = num(p && p.x, NaN);
    const y = num(p && p.y, NaN);
    if (!r || !Number.isFinite(x) || !Number.isFinite(y)) {
      return { ok: false, inside: false, xPct: 0, yPct: 0, dx: 0, dy: 0 };
    }
    const fx = (x - r.x) / r.width;
    const fy = (y - r.y) / r.height;
    return {
      ok: true,
      inside: fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1,
      xPct: fx * 100,
      yPct: fy * 100,
      // Hangi kenarın dışında: -1 sol/üst, +1 sağ/alt, 0 içeride.
      dx: fx < 0 ? -1 : fx > 1 ? 1 : 0,
      dy: fy < 0 ? -1 : fy > 1 ? 1 : 0,
    };
  }

  // clampToRegion — bölge dışındaki noktayı en yakın kenara yaslar. Kenar
  // oku bu noktaya çizilir.
  function clampToRegion(p, region) {
    const r = normRegion(region);
    if (!r) return { x: 0, y: 0 };
    return {
      x: Math.min(r.x + r.width, Math.max(r.x, num(p && p.x, r.x))),
      y: Math.min(r.y + r.height, Math.max(r.y, num(p && p.y, r.y))),
    };
  }

  // geom var mı: nokta, sürükleme, dikdörtgen ya da öğe kutusu.
  function hasGeom(g) {
    if (!g || typeof g !== 'object') return false;
    if (g.kind === 'point' || g.kind === 'drag' || g.kind === 'rect' || g.kind === 'element') return true;
    return false;
  }

  // marksFor — etkinlik satırlarından ÇİZİLECEK işaretleri üretir.
  // Sıra: `seq` artan. En yeni nokta/vurgu ayrı işaretlenir (canlı vurgu).
  function marksFor(rows, region) {
    const r = normRegion(region);
    const out = { points: [], drags: [], rects: [], outside: null, count: 0 };
    if (!r || !Array.isArray(rows)) return out;
    const withGeom = rows.filter((row) => row && hasGeom(row.geom))
      .slice()
      .sort((a, b) => (num(a.seq, 0) - num(b.seq, 0)));
    if (!withGeom.length) return out;

    const recent = withGeom.slice(-MAX_MARKS);
    for (const row of recent) {
      const g = row.geom;
      const act = String(g.act || row.op || '');
      if (g.kind === 'point') {
        out.points.push({ x: num(g.x, 0), y: num(g.y, 0), act: g.act || row.op, button: g.button || 'left', clicks: num(g.clicks, 1), seq: num(row.seq, 0), at: num(row.at, 0), error: !!row.error });
      } else if (g.kind === 'drag') {
        out.drags.push({
          from: { x: num(g.from && g.from.x, 0), y: num(g.from && g.from.y, 0) },
          to: { x: num(g.to && g.to.x, 0), y: num(g.to && g.to.y, 0) },
          seq: num(row.seq, 0), at: num(row.at, 0), error: !!row.error,
        });
        // Başlangıç AYRICA nokta olarak eklenmez: çizgi zaten `cv-drag-from`
        // halkasıyla o noktayı gösterir. İkisi birden eklenince aynı yerde hem
        // halka hem kocaman koordinat etiketi çıkıyor ve sahneyi kaplıyordu.
      } else if (g.kind === 'rect') {
        const w = num(g.w, 0);
        const h = num(g.h, 0);
        if (w > 0 && h > 0) out.rects.push({ kind: 'shot', x: num(g.x, 0), y: num(g.y, 0), w, h, seq: num(row.seq, 0) });
      } else if (g.kind === 'element') {
        const rc = Array.isArray(g.rect) ? g.rect.map(Number) : [];
        const w = num(rc[2], 0);
        const h = num(rc[3], 0);
        if (w > 0 && h > 0) {
          out.rects.push({ kind: 'element', x: num(rc[0], 0), y: num(rc[1], 0), w, h, role: String(g.role || ''), index: num(g.index, 0), seq: num(row.seq, 0) });
        }
        out.points.push({ x: num(g.x, 0), y: num(g.y, 0), act: act || 'click', button: 'left', clicks: 1, seq: num(row.seq, 0), at: num(row.at, 0), error: !!row.error });
      }
    }

    // Dikdörtgenler: en fazla son iki kutu (öğe + kare).
    out.rects = out.rects.slice(-2);
    out.drags = out.drags.slice(-1);
    out.points = out.points.slice(-MAX_MARKS);

    const newest = out.points[out.points.length - 1] || null;
    if (newest) {
      const m = mapPoint(newest, r);
      if (m.ok && !m.inside) {
        const edge = clampToRegion(newest, r);
        out.outside = { x: newest.x, y: newest.y, ex: edge.x, ey: edge.y, dx: m.dx, dy: m.dy };
      }
    }
    out.count = out.points.length;
    return out;
  }

  // ── DOM kurulumu ─────────────────────────────────────────────────────────
  // index.html'de ayrı bir kap yok: modül gövdeye kendi düğümlerini ekler.
  // Böylece LAN istemcisi de (aynı index.html) yüzeyi kendiliğinden alır.

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  const SVGNS = 'http://www.w3.org/2000/svg';
  function svgEl(tag, cls, attrs) {
    const n = document.createElementNS(SVGNS, tag);
    if (cls) n.setAttribute('class', cls);
    if (attrs) {
      for (const k of Object.keys(attrs)) {
        const v = attrs[k];
        if (v != null) n.setAttribute(k, String(v));
      }
    }
    return n;
  }

  const S = {
    status: null,
    rows: [],
    preview: null,
    marks: null,
    panelOpen: false,
    previewAt: 0,
    previewBusy: false,
    seqTimer: null,
    mounted: false,
  };

  let band = null;
  let panel = null;
  const el_ = {};

  function mount() {
    if (S.mounted) return;
    if (!document.body) return;
    S.mounted = true;

    // ── bant ──
    band = el('div', 'cv-band');
    band.hidden = true;
    band.setAttribute('role', 'status');
    band.setAttribute('aria-live', 'polite');
    const dot = el('span', 'cv-dot');
    const body = el('span', 'cv-body');
    el_.title = el('span', 'cv-title');
    el_.detail = el('span', 'cv-detail');
    el_.clock = el('span', 'cv-clock');
    body.appendChild(el_.title);
    body.appendChild(el_.detail);
    const btnStop = el('button', 'cv-btn cv-stop', 'Durdur');
    btnStop.type = 'button';
    btnStop.title = 'Bilgisayar denetimini anında geri al — ajanın devam eden eylemi de düşer';
    const btnMore = el('button', 'cv-btn cv-more', 'Ayrıntı');
    btnMore.type = 'button';
    btnMore.setAttribute('aria-expanded', 'false');
    band.appendChild(dot);
    band.appendChild(body);
    band.appendChild(el_.clock);
    band.appendChild(btnMore);
    band.appendChild(btnStop);

    // ── panel ──
    panel = el('div', 'cv-panel');
    panel.hidden = true;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Bilgisayar kullanımı ayrıntısı');
    const head = el('div', 'cv-head');
    const headText = el('div', 'cv-head-text');
    el_.pTitle = el('div', 'cv-p-title', 'Bilgisayar kullanımı');
    el_.pCount = el('div', 'cv-p-count', '0 eylem');
    headText.appendChild(el_.pTitle);
    headText.appendChild(el_.pCount);
    const btnClose = el('button', 'icon-btn cv-close', '×');
    btnClose.type = 'button';
    btnClose.title = 'Kapat';
    btnClose.setAttribute('aria-label', 'Kapat');
    head.appendChild(headText);
    head.appendChild(btnClose);

    // ── kare + işaret katmanı ──
    el_.shot = el('div', 'cv-shot');
    el_.stage = el('div', 'cv-stage');
    el_.stage.hidden = true;
    el_.shotImg = el('img', 'cv-shot-img');
    el_.shotImg.alt = 'Ajana gösterilen masaüstü';
    el_.ov = document.createElementNS(SVGNS, 'svg');
    el_.ov.setAttribute('class', 'cv-ov');
    el_.ov.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    el_.ov.setAttribute('aria-hidden', 'true');
    el_.labs = el('div', 'cv-labs');
    el_.stage.appendChild(el_.shotImg);
    el_.stage.appendChild(el_.ov);
    el_.stage.appendChild(el_.labs);
    el_.hoverBox = el('div', 'cv-hover');
    el_.hoverBox.hidden = true;
    el_.stage.appendChild(el_.hoverBox);
    const btnShot = el('button', 'cv-btn cv-shotbtn', 'Kareyi göster');
    btnShot.type = 'button';
    btnShot.title = 'Ajana gösterilen masaüstünün anlık görüntüsünü al';
    el_.shotNote = el('div', 'cv-shot-note', '');
    el_.shot.appendChild(el_.stage);
    const shotRow = el('div', 'cv-shot-row');
    shotRow.appendChild(btnShot);
    shotRow.appendChild(el_.shotNote);
    el_.shot.appendChild(shotRow);

    el_.list = el('div', 'cv-list');
    el_.list.setAttribute('aria-label', 'Masaüstü eylemleri');

    const foot = el('div', 'cv-foot');
    el_.footNote = el('span', 'cv-foot-note', '');
    const btnPanelStop = el('button', 'cv-btn cv-stop', 'Durdur');
    btnPanelStop.type = 'button';
    btnPanelStop.title = 'Bilgisayar denetimini anında geri al';
    const btnResume = el('button', 'cv-btn cv-resume', 'Yeniden aç');
    btnResume.type = 'button';
    btnResume.title = 'Bilgisayar kullanımını yeniden etkinleştir';
    foot.appendChild(el_.footNote);
    foot.appendChild(btnResume);
    foot.appendChild(btnPanelStop);

    panel.appendChild(head);
    panel.appendChild(el_.shot);
    panel.appendChild(el_.list);
    panel.appendChild(foot);

    document.body.appendChild(band);
    document.body.appendChild(panel);

    const stop = () => panic('kullanıcı durdurdu');
    btnStop.addEventListener('click', stop);
    btnPanelStop.addEventListener('click', stop);
    btnClose.addEventListener('click', () => setPanel(false));
    btnMore.addEventListener('click', () => setPanel(!S.panelOpen));
    btnResume.addEventListener('click', () => resume());
    btnShot.addEventListener('click', () => loadPreview(true));
    panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') setPanel(false); });

    // Kare üzerinde canlı koordinat okuması: kullanıcı "ajan buraya mı
    // tıkladı" sorusunu fareyi gezdirerek yanıtlar; okuma, ajanın kullandığı
    // fiziksel ekran koordinatıdır (yüzde değil).
    el_.stage.addEventListener('pointermove', onHover);
    el_.stage.addEventListener('pointerleave', hideHover);

    // Dışarı tıklayınca panel kapanır; bant AÇIK kalmaya devam eder.
    document.addEventListener('pointerdown', (e) => {
      if (!S.panelOpen) return;
      if (panel.contains(e.target)) return;
      setPanel(false);
    }, true);

    // Pencere yeniden boyutlanınca sahne genişliği değişir; en-boy oranı
    // korunurken kare yeniden ölçeklenmeli.
    if (typeof ResizeObserver === 'function') {
      try {
        new ResizeObserver(() => { layoutStage(); renderOverlay(true); }).observe(el_.shot);
      } catch { /* desteklenmiyorsa resize dinleyicisi yeter */ }
    }
    window.addEventListener('resize', () => { layoutStage(); renderOverlay(true); });
  }

  // ── çizim ────────────────────────────────────────────────────────────────

  // paint artık doğrudan çizer. rAF KULLANILMAZ: kare üretmeyen pencerede
  // (arkada/örtülü/küçültülmüş) rAF hiç tetiklenmez ve "bilgisayar kontrol
  // ediliyor" bandı sessizce eski kalırdı. Maliyet önemsizdir: satır listesi
  // imzayla korunur, yalnız gerçek değişimde yeniden kurulur.
  function paint() {
    paintNow();
  }

  function paintNow() {
    if (!band) return;
    const v = derive(S.status, Date.now());
    const show = v.mode !== 'hidden';
    band.hidden = !show;
    band.className = 'cv-band cv-' + v.mode;
    el_.title.textContent = v.title;
    el_.detail.textContent = v.detail || '';
    el_.clock.textContent = v.elapsedMs > 400 ? (v.elapsedMs / 1000).toFixed(1) + ' sn' : '';
    el_.clock.hidden = !(v.mode === 'live' && v.elapsedMs > 400);

    // Rozetle birlikte: kapı açık değilse bant da yok, rozet de gizli.
    el_.pCount.textContent = v.count + ' eylem';
    el_.footNote.textContent = v.lastError || '';
    panel.className = 'cv-panel cv-p-' + v.mode;
    el_.pTitle.textContent = v.title || 'Bilgisayar kullanımı';
    renderRows();
    renderOverlay(false);
    if (!S.panelOpen && v.mode === 'live' && v.count > 0) loadPreview(false);
  }

  function renderRows() {
    if (!el_.list) return;
    const want = S.rows.slice(-MAX_ROWS).reverse();
    const sig = want.map((r) => r.seq + ':' + r.phase).join('|');
    if (el_.list.dataset.sig === sig) return;
    el_.list.dataset.sig = sig;
    el_.list.textContent = '';
    if (!want.length) {
      el_.list.appendChild(el('div', 'cv-empty', 'Henüz masaüstü eylemi yok.'));
      return;
    }
    for (const r of want) {
      const row = el('div', 'cv-row cv-row-' + r.phase);
      const t = el('span', 'cv-row-t', timeOf(r.at));
      const label = el('span', 'cv-row-label', r.label || r.op);
      const detail = el('span', 'cv-row-detail', r.error || r.detail || '');
      row.appendChild(t);
      row.appendChild(label);
      row.appendChild(detail);
      if (r.ms) row.appendChild(el('span', 'cv-row-ms', Math.round(r.ms) + ' ms'));
      el_.list.appendChild(row);
    }
  }

  function timeOf(at) {
    const d = new Date(Number(at) || Date.now());
    const p = (n) => String(n).padStart(2, '0');
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  // ── işaret katmanı ───────────────────────────────────────────────────────

  // layoutStage — sahneyi bölgenin en-boy oranında, tam piksel ölçüsünde
  // boyutlar. `max-height` ile KIRPMA YOK: kırpılan kutuda görüntü letterbox
  // olur (object-fit:contain) ve yüzde konumlu etiketler kayardı. Bunun yerine
  // genişlik, yükseklik tavanına sığacak şekilde daraltılır — kutu her zaman
  // görüntüyle birebir aynı orandadır.
  function layoutStage() {
    const r = normRegion(S.preview && S.preview.region);
    if (!el_.stage || !el_.shot || !r) return false;
    // Kullanılabilir genişlik: kare kutusunun iç boşluğu.
    const avail = Math.max(60, Math.round(el_.shot.clientWidth - 28));
    const ar = r.width / r.height;
    let w = avail;
    if (w / ar > STAGE_MAX_H) w = Math.max(60, Math.round(STAGE_MAX_H * ar));
    const h = Math.max(30, Math.round(w / ar));
    // Aynı ölçüyü her 200 ms yeniden yazmak gereksiz stil hesabı tetikler.
    const size = w + 'x' + h;
    if (el_.stage.dataset.size !== size) {
      el_.stage.dataset.size = size;
      el_.stage.style.width = w + 'px';
      el_.stage.style.height = h + 'px';
    }
    return true;
  }

  function pct(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }

  // renderOverlay — kare üzerindeki işaretleri çizer. `force` yoksa ve imza
  // değişmediyse hiçbir şey yapmaz (paint her 200 ms çağrılıyor).
  function renderOverlay(force) {
    if (!el_.ov || !el_.stage) return;
    const pv = S.preview;
    const region = normRegion(pv && pv.region);
    if (!region) {
      el_.stage.hidden = true;
      el_.ov.textContent = '';
      el_.labs.textContent = '';
      return;
    }
    el_.stage.hidden = false;
    const marks = marksFor(S.rows, region);
    S.marks = marks;
    const cur = pv.cursor && Number.isFinite(Number(pv.cursor.x)) ? pv.cursor : null;
    const sig = [
      num(pv.at, 0), region.x, region.y, region.width, region.height,
      marks.points.length ? marks.points[marks.points.length - 1].seq : 0,
      marks.rects.length ? marks.rects[marks.rects.length - 1].seq : 0,
      marks.drags.length ? marks.drags[marks.drags.length - 1].seq : 0,
      marks.outside ? marks.outside.x + ',' + marks.outside.y : '',
      cur ? Math.round(cur.x) + ',' + Math.round(cur.y) : '',
      (pv.monitors || []).length,
    ].join('|');
    if (!force && el_.ov.dataset.sig === sig) { layoutStage(); return; }
    el_.ov.dataset.sig = sig;

    layoutStage();
    // viewBox = FİZİKSEL EKRAN uzayı: çizim birimleri ekran pikseli.
    el_.ov.setAttribute('viewBox', [region.x, region.y, region.width, region.height].join(' '));
    el_.ov.textContent = '';

    const unit = Math.max(2, region.width / 220); // işaret ölçeği (ekran px)
    const frag = document.createDocumentFragment();
    const layer = (name) => { const g = svgEl('g', 'cv-l-' + name); frag.appendChild(g); return g; };

    // 1) Monitör çerçeveleri: kullanıcı karenin hangi ekranı gösterdiğini görsün.
    const gMon = layer('mon');
    for (const m of (pv.monitors || [])) {
      const mw = num(m && m.width, 0);
      const mh = num(m && m.height, 0);
      if (!(mw > 0) || !(mh > 0)) continue;
      const mx = num(m.x, 0);
      const my = num(m.y, 0);
      if (mx === region.x && my === region.y && mw === region.width && mh === region.height) continue;
      gMon.appendChild(svgEl('rect', 'cv-mon' + (m.primary === true ? ' cv-mon-primary' : ''), {
        x: mx, y: my, width: mw, height: mh,
      }));
    }

    // 2) Kutular: öğe hedefi (erişilebilirlik) ve yakalanan bölge.
    const gBox = layer('box');
    for (const b of marks.rects) {
      const newest = b === marks.rects[marks.rects.length - 1];
      gBox.appendChild(svgEl('rect', 'cv-box cv-box-' + b.kind + (newest ? ' cv-box-last' : ''), {
        x: b.x, y: b.y, width: b.w, height: b.h,
      }));
    }

    // 3) Sürükleme: başlangıç → bitiş, ok ucuyla.
    const gDrag = layer('drag');
    for (const d of marks.drags) {
      gDrag.appendChild(svgEl('line', 'cv-drag', {
        x1: d.from.x, y1: d.from.y, x2: d.to.x, y2: d.to.y,
      }));
      gDrag.appendChild(svgEl('circle', 'cv-drag-from', { cx: d.from.x, cy: d.from.y, r: unit * 0.9 }));
      const ang = Math.atan2(d.to.y - d.from.y, d.to.x - d.from.x) * 180 / Math.PI;
      const a = unit * 1.5;
      gDrag.appendChild(svgEl('path', 'cv-arrowhead', {
        d: 'M0 0 L' + (-a) + ' ' + (-a * 0.6) + ' L' + (-a) + ' ' + (a * 0.6) + ' Z',
        transform: 'translate(' + d.to.x + ' ' + d.to.y + ') rotate(' + Math.round(ang) + ')',
      }));
    }

    // 4) Noktalar: son işaret vurgulu (halka + artı), öncekiler soluk iz.
    const gPt = layer('point');
    marks.points.forEach((pt, i) => {
      const last = i === marks.points.length - 1;
      if (last) {
        gPt.appendChild(svgEl('circle', 'cv-ring', { cx: pt.x, cy: pt.y, r: unit * 2.6 }));
        gPt.appendChild(svgEl('line', 'cv-cross', {
          x1: pt.x - unit * 4.2, y1: pt.y, x2: pt.x + unit * 4.2, y2: pt.y,
        }));
        gPt.appendChild(svgEl('line', 'cv-cross', {
          x1: pt.x, y1: pt.y - unit * 4.2, x2: pt.x, y2: pt.y + unit * 4.2,
        }));
      }
      const cls = 'cv-pt' + (last ? ' cv-pt-last' : '')
        + (pt.button === 'right' ? ' cv-pt-right' : pt.button === 'middle' ? ' cv-pt-middle' : '')
        + (pt.error ? ' cv-pt-error' : '');
      gPt.appendChild(svgEl('circle', cls, { cx: pt.x, cy: pt.y, r: last ? unit * 1.5 : unit * 0.9 }));
    });

    // 5) Bölge dışı: nokta ekran dışındaysa kenara yaslanmış ok + okuma.
    if (marks.outside) {
      const o = marks.outside;
      gPt.appendChild(svgEl('circle', 'cv-out', { cx: o.ex, cy: o.ey, r: unit * 2.2 }));
      const ang = Math.atan2(o.dy || 0, o.dx || 0) * 180 / Math.PI;
      const a = unit * 1.8;
      gPt.appendChild(svgEl('path', 'cv-arrowhead cv-arrow-out', {
        d: 'M0 0 L' + (-a) + ' ' + (-a * 0.6) + ' L' + (-a) + ' ' + (a * 0.6) + ' Z',
        transform: 'translate(' + o.ex + ' ' + o.ey + ') rotate(' + Math.round(ang) + ')',
      }));
    }

    // 6) İmleç: karenin çekildiği andaki gerçek fare konumu.
    const gCur = layer('cursor');
    if (cur) {
      const cx = num(cur.x, 0);
      const cy = num(cur.y, 0);
      gCur.appendChild(svgEl('path', 'cv-cur', {
        d: 'M0 0 L0 ' + (unit * 3.4) + ' L' + (unit * 0.95) + ' ' + (unit * 2.5)
          + ' L' + (unit * 1.9) + ' ' + (unit * 3.6) + ' L' + (unit * 2.6) + ' ' + (unit * 3.1)
          + ' L' + (unit * 1.65) + ' ' + (unit * 2.05) + ' L' + (unit * 2.85) + ' ' + (unit * 2.05) + ' Z',
        transform: 'translate(' + cx + ' ' + cy + ')',
      }));
    }

    el_.ov.appendChild(frag);
    renderLabels(marks, region);
  }

  // renderLabels — HTML etiketler (SVG metni değil): viewBox küçültmesi
  // yazıyı okunamaz boyuta indirirdi. Konum yüzdeyle verilir, bu yüzden
  // sahnenin letterbox'ı OLMAMALIDIR (bkz. layoutStage).
  function renderLabels(marks, region) {
    if (!el_.labs) return;
    el_.labs.textContent = '';
    const add = (x, y, cls, text, anchor, forceBelow) => {
      const m = mapPoint({ x, y }, region);
      if (!m.ok) return;
      // Üst kenara yakın etiket sahnenin dışına taşar ve `overflow:hidden`
      // onu kırpar. O yüzden yer yoksa etiket ALT tarafa çevrilir; öğe
      // etiketi de kutunun sol kenarına hizalanır (ortaya konsaydı hedefi
      // ve nokta etiketini kapatırdı).
      const below = m.yPct < 14 || forceBelow === true;
      const start = anchor === 'start';
      const lab = el('div', 'cv-lab ' + cls
        + (below ? ' cv-lab-down' : '')
        + (start ? ' cv-lab-start' : ''), text);
      lab.style.left = pct(start ? Math.max(m.xPct, 1) : m.xPct, 1, 98) + '%';
      lab.style.top = pct(m.yPct, 3, 97) + '%';
      el_.labs.appendChild(lab);
    };
    const elBox = marks.rects.slice().reverse().find((b) => b.kind === 'element');
    // Hedef KUTUSU varsa iki etiket aynı yükseklikte buluşup üst üste binerdi
    // (kutu etiketi yukarıda, nokta etiketi de kutu merkezinin üstünde). Kural:
    // birincil etiket yukarıda kalır, koordinat etiketi ALT tarafa iner.
    const last = marks.points[marks.points.length - 1] || null;
    if (last) add(last.x, last.y, 'cv-lab-pt', last.x + ', ' + last.y, null, !!elBox);
    if (elBox) {
      const nm = elBox.role ? elBox.role : 'öğe';
      // Etiket kutunun SOL-ÜST köşesine: ortaya konsaydı hedefin kendisini ve
      // varsa nokta etiketini kapatırdı.
      add(elBox.x, elBox.y, 'cv-lab-el', (nm + (elBox.index ? ' #' + elBox.index : '')).slice(0, 28), 'start');
    }
    if (marks.outside) {
      add(marks.outside.ex, marks.outside.ey, 'cv-lab-out', 'ekran dışı ' + marks.outside.x + ', ' + marks.outside.y);
    }
  }

  // screenAt — sahne üzerindeki bir fare olayını EKRAN koordinatına çevirir.
  // Birincil yol SVG'nin kendi dönüşümüdür (getScreenCTM); tarayıcı bunu
  // vermezse aynı eşleme yüzdeyle yeniden kurulur. İki yol aynı sonucu
  // vermelidir — kapı bunu sınar.
  function screenAt(ev) {
    const pv = S.preview;
    const region = normRegion(pv && pv.region);
    if (!region || !el_.ov || !ev) return null;
    try {
      if (el_.ov.getScreenCTM && el_.ov.createSVGPoint) {
        const m = el_.ov.getScreenCTM();
        if (m) {
          const p = el_.ov.createSVGPoint();
          p.x = ev.clientX;
          p.y = ev.clientY;
          const q = p.matrixTransform(m.inverse());
          return { x: Math.round(q.x), y: Math.round(q.y) };
        }
      }
    } catch { /* aşağıdaki yüzde yolu */ }
    const box = el_.ov.getBoundingClientRect();
    if (!box.width || !box.height) return null;
    return {
      x: Math.round(region.x + ((ev.clientX - box.left) / box.width) * region.width),
      y: Math.round(region.y + ((ev.clientY - box.top) / box.height) * region.height),
    };
  }

  function onHover(ev) {
    const p = screenAt(ev);
    if (!p || !el_.hoverBox) return;
    const region = normRegion(S.preview && S.preview.region);
    const m = mapPoint(p, region);
    el_.hoverBox.hidden = false;
    el_.hoverBox.textContent = p.x + ', ' + p.y;
    el_.hoverBox.style.left = pct(m.xPct, 1, 99) + '%';
    el_.hoverBox.style.top = pct(m.yPct, 2, 98) + '%';
    el_.hoverBox.classList.toggle('cv-hover-out', !m.inside);
  }

  function hideHover() {
    if (el_.hoverBox) el_.hoverBox.hidden = true;
  }

  // ── veri ─────────────────────────────────────────────────────────────────

  function setStatus(st) {
    if (!st || typeof st !== 'object') return;
    S.status = st;
    // Panel sonradan açılırsa geçmiş kaydı ana süreçten (journal) geri yükle:
    // "ne oldu" sorusu, olayları kaçırmış kullanıcı için de yanıtlanmalı.
    if (!S.rows.length && Array.isArray(st.journal) && st.journal.length) {
      S.rows = st.journal.slice(-MAX_ROWS * 2).map((r) => Object.assign({}, r));
    }
    // Durum IPC'den tazelendiğinde de canlı sayaç işlemeli: ticker yalnız
    // onActivity'de başlarsa, setStatus ile gelen canlı bir eylemde süre
    // donar (bant "0.0 sn"de kalır).
    syncTicker();
    paint();
  }

  // onActivity — ana süreçten gelen olay. Aynı kayıt iki kez gelirse (start
  // sonra done) tek satırda birleşir; yoksa günlük "her eylem iki satır" olurdu.
  function onActivity(ev) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.type === 'revoked') { refresh(); paint(); return; }
    if (ev.type === 'resumed') { refresh(); paint(); return; }
    if (ev.type !== 'activity') return;
    const last = S.rows[S.rows.length - 1];
    if (last && last.seq === ev.seq && last.op === ev.op) {
      S.rows[S.rows.length - 1] = Object.assign({}, last, ev);
    } else {
      S.rows.push(Object.assign({}, ev));
      if (S.rows.length > MAX_ROWS * 2) S.rows.splice(0, S.rows.length - MAX_ROWS * 2);
    }
    // Süre sayacı yalnız canlı eylemde işler; boşta sayaç turu çalıştırmaya
    // devam etmemeli.
    syncTicker();
    paint();
    if (ev.op === 'shot' && ev.phase === 'done' && S.panelOpen) loadPreview(false);
    // Konum işareti, karenin kendisiyle aynı anda tazelenmeli: eylem bittikten
    // sonra yeni kare alınmazsa işaret eski duvar kâğıdının üstünde kalır.
    if (ev.phase === 'done' && ev.geom && S.panelOpen) loadPreview(false);
  }

  function syncTicker() {
    const live = !!(S.status && S.status.active && S.status.active.phase === 'start');
    if (live && !S.seqTimer) {
      S.seqTimer = setInterval(() => { if (el_.clock) paint(); }, 200);
    } else if (!live && S.seqTimer) {
      clearInterval(S.seqTimer);
      S.seqTimer = null;
    }
  }

  function setPanel(open) {
    S.panelOpen = open === true;
    if (panel) {
      panel.hidden = !S.panelOpen;
      panel.classList.toggle('on', S.panelOpen);
    }
    const btn = band && band.querySelector('.cv-more');
    if (btn) {
      btn.setAttribute('aria-expanded', S.panelOpen ? 'true' : 'false');
      btn.textContent = S.panelOpen ? 'Gizle' : 'Ayrıntı';
    }
    if (S.panelOpen) { paintNow(); loadPreview(false); }
  }

  function host() {
    return window.remona || null;
  }

  function refresh() {
    const b = host();
    if (!b || typeof b.computerStatus !== 'function') return Promise.resolve(null);
    return Promise.resolve(b.computerStatus()).then(setStatus).catch(() => null);
  }

  function panic(why) {
    const b = host();
    if (!b || typeof b.computerPanic !== 'function') return;
    Promise.resolve(b.computerPanic(why)).then((st) => {
      setStatus(st);
      setPanel(false);
    }).catch(() => {});
  }

  function resume() {
    const b = host();
    if (!b || typeof b.computerSetEnabled !== 'function') return;
    Promise.resolve(b.computerSetEnabled(true)).then(setStatus).catch(() => {});
  }

  // setPreview — ana süreçten gelen kare + geometri. Kare görüntüsü ile
  // bölge/ölçek/monitör bilgisi TEK pakette gelir; ayrı gelirlerse işaret
  // katmanı bir an yanlış kareye çizili kalırdı.
  function setPreview(res) {
    if (!res || typeof res !== 'object') return;
    if (res.ok !== true || !res.dataUrl) {
      if (el_.shotNote) el_.shotNote.textContent = res.error ? String(res.error) : 'önizleme alınamadı';
      return;
    }
    const region = normRegion(res.region) || normRegion({
      x: 0, y: 0, width: res.width, height: res.height,
    });
    if (!region) return;
    S.preview = {
      at: num(res.at, Date.now()),
      region,
      scale: num(res.scale, res.imageWidth && region.width ? res.imageWidth / region.width : 1),
      imageWidth: num(res.imageWidth, region.width),
      imageHeight: num(res.imageHeight, region.height),
      monitors: Array.isArray(res.monitors) ? res.monitors : [],
      virtualScreen: res.virtualScreen || null,
      cursor: res.cursor && Number.isFinite(Number(res.cursor.x)) ? res.cursor : null,
    };
    if (el_.shotImg) el_.shotImg.src = res.dataUrl;
    if (el_.shotNote) {
      const bits = [region.width + '×' + region.height];
      if (region.x || region.y) bits.push('@' + region.x + ',' + region.y);
      const pctScale = Math.round(num(S.preview.scale, 1) * 100);
      if (pctScale !== 100) bits.push('%' + pctScale);
      const mons = S.preview.monitors.length;
      if (mons > 1) bits.push(mons + ' monitör');
      el_.shotNote.textContent = bits.join(' · ');
    }
    renderOverlay(true);
  }

  // loadPreview - kullanıcının kendi ekranını görmesi. Ana süreç kareyi
  // yakalar ve küçültür; burada yalnız "çok yakında aldım" soğuması vardır ki
  // canlı eylem sırasında her kare yeniden yakalanmasın.
  function loadPreview(force) {
    const b = host();
    if (!b || typeof b.computerPreview !== 'function') return;
    const now = Date.now();
    if (!force && (S.previewBusy || now - S.previewAt < PREVIEW_MIN_GAP_MS)) return;
    S.previewAt = now;
    S.previewBusy = true;
    Promise.resolve(b.computerPreview({ width: 900, force: force === true }))
      .then((r) => {
        if (!r || r.ok !== true) {
          if (el_.shotNote) el_.shotNote.textContent = r && r.error ? String(r.error) : 'önizleme alınamadı';
          return;
        }
        setPreview(r);
      })
      .catch((e) => { if (el_.shotNote) el_.shotNote.textContent = String((e && e.message) || e); })
      .then(() => { S.previewBusy = false; });
  }

  // init - modülün tek giriş noktası. app.js açılışta çağırır; çağrılmasa da
  // yayın dinleyicileri bağlanır (bant yine çalışır).
  function init() {
    mount();
    const b = host();
    if (b && typeof b.onComputerActivity === 'function') b.onComputerActivity(onActivity);
    if (b && typeof b.onComputerState === 'function') {
      b.onComputerState((st) => {
        setStatus(st);
        syncTicker();
      });
    }
    refresh().then(syncTicker);
  }

  const api = {
    init, derive, onActivity, setStatus, setPreview, loadPreview, setPanel,
    mapPoint, marksFor, normRegion, clampToRegion, screenAt,
    LINGER_MS,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  // Node'da (kapılar) `window` yoktur: saf geometri fonksiyonları orada da
  // sınanabilsin diye atama korumalıdır.
  if (typeof window !== 'undefined') window.RemonaComputer = api;
})();
