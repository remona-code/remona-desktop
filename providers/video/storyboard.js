// reMona — storyboard: çekim listesi, kamera ağacı ve süreklilik kapısı.
//
// ── NEDEN VAR ─────────────────────────────────────────────────────────────
// Video projesi çok adımlı bir planla üretilir: senaryo → storyboard → çekim
// (shot) → kamera ağacı → kare → video. Bu modül proje JSON'undan ÇEKİM listesini
// ve süreklilik raporunu TÜRETİR — LLM çağırmaz, ağ kullanmaz, dosya yazmaz.
// Böylece kapı (check:videostory) gerçek projeler üzerinde deterministik koşar.
//
// ── KAMERA AĞACI ──────────────────────────────────────────────────────────
// Kamera, "aynı konumdan çekilebilen çekimler" kümesidir; bir kamerayı yeniden
// kullanmak görsel sürekliliği korur, gereksiz yeni kamera açmak sahneyi dağıtır.
// Hareketli grafikte kamera konumunun karşılığı YERLEŞİM ÇIPASIDIR: tip + arka plan.
// Aynı çipaya dönen sahne daha önceki sahnenin görsel ailesine katılır ve
// `parentShotIdx` ile ona bağlanır (`priorityShotIdxs`).
//
// ── SINIR ─────────────────────────────────────────────────────────────────
// Burada üretilen hiçbir şey render'ı DEĞİŞTİRMEZ: çekim listesi projenin
// türevidir, ikinci bir doğruluk kaynağı değildir. Tek sözleşme
// `video/src/schema.ts`. Bu modül yalnız OKUR.
'use strict';

const fs = require('fs');
const path = require('path');

const STORYBOARD_VERSION = 1;

// Okuma hızı eşiği (karakter/saniye). Altyazı endüstrisi 15-20 cps'te rahat
// okunur; ekranda KELİME değil cümle okunduğu için 14'ü uyarı eşiği alıyoruz.
const MAX_CHARS_PER_SEC = 14;
// Tek çekimin üst sınırı: hareketli grafikte 8 saniyeden sonra dikkat düşer ve
// sahne "donmuş slayt" gibi okunur.
const MAX_SHOT_SECONDS = 8;
// Aynı kamera/yerleşimde üst üste bu kadar çekim monotonluk sayılır.
const MAX_SAME_CAMERA_RUN = 3;
// Üst üste aynı giriş hareketi bu sayıya ulaşınca mekanik durur.
const MAX_SAME_MOTION_RUN = 3;

// Çekim çerçevesi: video taslak akışı "shot type" alanının hareketli grafik karşılığı.
// `wide` = bağlam kurar, `insert` = bilgi verir, `close` = tek fikre odaklanır.
const FRAMING = {
  title: { name: 'full-frame card', kind: 'wide', note: 'bağlam kurar' },
  bullets: { name: 'list panel', kind: 'insert', note: 'madde madde bilgi' },
  media: { name: 'image plate', kind: 'plate', note: 'görsel taşıyıcı' },
  quote: { name: 'text insert', kind: 'close', note: 'tek fikre odaklanır' },
  chart: { name: 'data frame', kind: 'insert', note: 'sayısal karşılaştırma' },
};

// Sahne girişi → kamera dili. `motion` bir animasyon adıdır; storyboard
// çekim dilinde karşılığı vardır ve ajan bunu okuyunca ritmi görür.
const MOTION_CAMERA = {
  none: 'static',
  fade: 'dissolve-in',
  rise: 'vertical reveal',
  scale: 'push-in',
};

/** Bir sahnenin kullanıcıya görünen metni (şema `sceneTextLength` ile aynı kural). */
function sceneText(scene) {
  const props = (scene && scene.props) || {};
  switch (scene && scene.type) {
    case 'title':
      return [props.text, props.sub].filter((s) => typeof s === 'string').join(' ');
    case 'bullets': {
      const items = Array.isArray(props.items) ? props.items : [];
      return [props.heading, ...items].filter((s) => typeof s === 'string').join(' ');
    }
    case 'media':
      return typeof props.caption === 'string' ? props.caption : '';
    case 'quote':
      return [props.text, props.author].filter((s) => typeof s === 'string').join(' ');
    case 'chart': {
      const labels = Array.isArray(props.labels) ? props.labels : [];
      return [props.caption, ...labels].filter((s) => typeof s === 'string').join(' ');
    }
    default:
      return '';
  }
}

/**
 * Yerleşim çıpası: aynı çıpa = aynı kamera. Tip değişirse çerçeve değişir
 * (video taslak akışı: "shot size, angle and focus differ significantly"), arka plan
 * değişirse ışık/atmosfer değişir — ikisi de yeni kamera demektir.
 */
function layoutAnchor(scene, background) {
  return `${(scene && scene.type) || '?'}|${background || ''}`;
}

function round(n, digits) {
  const f = 10 ** (digits || 1);
  return Math.round(n * f) / f;
}

/** Saniye cinsinden sahne süresi; fps geçersizse 30 varsayılır. */
function shotSeconds(scene, fps) {
  const dur = Number(scene && scene.dur) || 0;
  return dur / (fps || 30);
}

/**
 * Projeden çekim listesi + kamera ağacı türetir.
 * @param {object} project doğrulanmış proje JSON'u
 * @param {object} [opts] { assetsDir, checkAssets }
 */
function buildStoryboard(project, opts) {
  const o = opts || {};
  const meta = (project && project.meta) || {};
  const fps = Number(meta.fps) > 0 ? Number(meta.fps) : 30;
  const background = String(meta.background || '');
  const scenes = Array.isArray(project && project.scenes) ? project.scenes : [];

  const shots = [];
  const camerasByAnchor = new Map();
  const cameras = [];
  // Bir çıpaya dönüldüğünde çekimin ilk karesi önceki çekimden devralınır —
  // video taslak akışı "parent camera" bağı. Çıpa başına son çekim indeksi tutulur.
  const lastShotByAnchor = new Map();

  scenes.forEach((scene, index) => {
    const anchor = layoutAnchor(scene, background);
    let camera = camerasByAnchor.get(anchor);
    const text = sceneText(scene);
    const seconds = shotSeconds(scene, fps);
    const from = Number(scene.from) || 0;
    const dur = Number(scene.dur) || 0;

    let parentShotIdx = null;
    if (!camera) {
      camera = {
        idx: cameras.length,
        anchor,
        sceneType: String(scene.type || ''),
        activeShotIdxs: [],
        parentShotIdx: null,
        reason: null,
        // Çıpa ilk kez açılıyorsa gerekçe "yeni çerçeve"; ikinci kez açılışta
        // bu kamera zaten kurulu olduğu için gerekçe geri dönüş olur.
        isReturn: false,
      };
      camerasByAnchor.set(anchor, camera);
      cameras.push(camera);
    } else {
      // Aynı çıpaya geri dönüş: kamera yeniden kullanılıyor, ilk kare
      // önceki kullanımın son çekiminden türetilir.
      camera.isReturn = true;
      parentShotIdx = lastShotByAnchor.get(anchor);
      if (camera.parentShotIdx === null && parentShotIdx !== null) {
        camera.parentShotIdx = parentShotIdx;
        camera.reason = `çerçeve ${camera.activeShotIdxs[0]} numaralı çekimde kuruldu; `
          + `görsel aile korunsun diye yeni kamera açılmadı`;
      }
    }

    const framing = FRAMING[scene.type] || { name: 'unknown', kind: 'other', note: '' };
    const motion = typeof scene.motion === 'string' ? scene.motion : 'none';

    const shot = {
      idx: index,
      sceneId: String(scene.id || `s${index + 1}`),
      sceneType: String(scene.type || ''),
      camIdx: camera.idx,
      from,
      dur,
      frames: dur,
      seconds: round(seconds, 2),
      timecode: `${round(from / fps, 2)}s–${round((from + dur) / fps, 2)}s`,
      framing: framing.name,
      framingKind: framing.kind,
      cameraMove: MOTION_CAMERA[motion] || 'static',
      motion,
      onScreenText: text,
      textLength: text.length,
      // Okunabilirlik: sahne metni saniye başına kaç karakter demek?
      charsPerSec: seconds > 0 ? round(text.length / seconds, 1) : 0,
      isLast: index === scenes.length - 1,
      parentShotIdx,
      asset: scene.type === 'media' && scene.props ? String(scene.props.src || '') : null,
      note: framing.note,
    };
    shots.push(shot);
    camera.activeShotIdxs.push(index);
    lastShotByAnchor.set(anchor, index);
  });

  // video taslak akışı: "renders whose frames other cameras depend on must go first".
  // Burada karşılığı: başka çekimin ilk karesini besleyen çekimler önce
  // DOĞRULANIR — süreklilik oradan başlar.
  const priorityShotIdxs = cameras
    .filter((c) => c.parentShotIdx !== null && c.parentShotIdx !== undefined)
    .map((c) => c.parentShotIdx);

  const issues = continuityIssues(shots, cameras, project, {
    fps,
    assetsDir: o.assetsDir,
    checkAssets: o.checkAssets,
  });

  return {
    v: STORYBOARD_VERSION,
    id: String((project && project.id) || ''),
    title: String(meta.title || ''),
    width: Number(meta.width) || 0,
    height: Number(meta.height) || 0,
    fps,
    frames: shots.reduce((total, s) => total + s.dur, 0),
    seconds: round(shots.reduce((total, s) => total + s.seconds, 0), 2),
    shots,
    cameras: cameras.map((c) => ({
      idx: c.idx,
      sceneType: c.sceneType,
      activeShotIdxs: c.activeShotIdxs,
      parentShotIdx: c.parentShotIdx,
      reason: c.reason,
    })),
    priorityShotIdxs,
    // video taslak akışı `plan_text_artifacts()` aşama adları; panel/ajan hangi adımın
    // hangi sayıyı ürettiğini görsün.
    stages: [
      { stage: 'storyboard', ok: shots.length > 0, detail: `${shots.length} çekim` },
      { stage: 'decompose_shots', ok: shots.length > 0, detail: `${shots.length} çekim açıklaması` },
      { stage: 'construct_camera_tree', ok: cameras.length > 0, detail: `${cameras.length} kamera` },
      { stage: 'continuity_check', ok: issues.length === 0, detail: `${issues.length} bulgu` },
    ],
    // Ağır ihlal (error) render'ı ENGELLEMEZ — kapı burada bilgi verir, karar
    // ajanın/kullanıcınındır. Şema doğrulamasının aksine bu bir stil kapısıdır.
    issues,
    errors: issues.filter((i) => i.severity === 'error').length,
    warnings: issues.filter((i) => i.severity === 'warn').length,
  };
}

/**
 * Süreklilik kapısı — video taslak akışı "Consistency Check" adımının bizdeki karşılığı.
 * Her bulgu bir ONARIM önerisi taşır: ajan raporu okuyup doğrudan düzeltebilsin.
 */
function continuityIssues(shots, cameras, project, ctx) {
  const issues = [];
  const add = (severity, code, path, message, hint) => {
    issues.push({ severity, code, path, message, hint });
  };

  if (shots.length === 0) {
    add('error', 'empty', 'scenes', 'hiç çekim yok', 'en az bir sahne yaz');
    return issues;
  }

  // 1) Açılış bağlam kurmalı (video taslak akışı: ilk çekim en geniş çekim olmalı).
  if (shots[0].sceneType !== 'title') {
    add('warn', 'opening', `scenes[0]`,
      `ilk çekim "${shots[0].sceneType}", bağlam kuran bir açılış değil`,
      'ilk sahneyi `title` yap ya da bilinçli olduğunu söyle');
  }

  // 2) Kapanış bir kapanış olmalı: chart/bullets ile biten video "kesilmiş" durur.
  const last = shots[shots.length - 1];
  if (last.sceneType !== 'title' && last.sceneType !== 'quote') {
    add('warn', 'closing', `scenes[${last.idx}]`,
      `son çekim "${last.sceneType}" ile bitiyor`,
      'kapanışa `title` veya `quote` sahnesi ekle');
  }

  // 3) Çekim başına okuma hızı ve süre.
  shots.forEach((shot) => {
    if (shot.charsPerSec > MAX_CHARS_PER_SEC) {
      add('warn', 'reading-speed', `scenes[${shot.idx}]`,
        `${shot.textLength} karakter / ${shot.seconds} sn = ${shot.charsPerSec} cps (eşik ${MAX_CHARS_PER_SEC})`,
        `\`dur\` değerini ~${Math.ceil(shot.textLength / MAX_CHARS_PER_SEC)} saniyeye çıkar ya da metni kısalt`);
    }
    if (shot.seconds > MAX_SHOT_SECONDS) {
      add('warn', 'long-take', `scenes[${shot.idx}]`,
        `${shot.seconds} sn tek çekim (eşik ${MAX_SHOT_SECONDS})`,
        'sahneyi ikiye böl ya da süreyi kısalt');
    }
    if (shot.textLength === 0 && !shot.asset) {
      add('error', 'empty-frame', `scenes[${shot.idx}]`,
        'ne metin ne görsel: çekim boş bir kare',
        'metin ekle ya da `media` sahnesi kullan');
    }
  });

  // 4) Aynı kamerada üst üste çekim = monotonluk.
  let runType = null;
  let runLen = 0;
  shots.forEach((shot) => {
    if (shot.camIdx === runType) {
      runLen += 1;
      if (runLen === MAX_SAME_CAMERA_RUN) {
        add('warn', 'camera-monotony', `scenes[${shot.idx}]`,
          `${runLen}. kez üst üste aynı çerçeve (${shot.framing})`,
          'araya başka bir çerçeve koy: `quote`, `media` ya da `chart`');
      }
    } else {
      runType = shot.camIdx;
      runLen = 1;
    }
  });

  // 5) Üst üste aynı giriş hareketi mekanik durur.
  let motion = null;
  let motionLen = 0;
  shots.forEach((shot) => {
    if (shot.motion === motion) {
      motionLen += 1;
      if (motionLen === MAX_SAME_MOTION_RUN) {
        add('warn', 'motion-repeat', `scenes[${shot.idx}]`,
          `${motionLen}. kez üst üste "${shot.motion}" hareketi`,
          'bir iki sahnede `none` ya da farklı bir hareket kullan');
      }
    } else {
      motion = shot.motion;
      motionLen = 1;
    }
  });

  // 6) Varlık dosyası gerçekten var mı? Şema yalnız YOL biçimini doğrular;
  //    olmayan dosya render anında siyah kare olur (video taslak akışı "missing asset"
  //    sınıfı). Disk erişimi yoksa bu kontrol sessizce atlanır.
  if (ctx && ctx.checkAssets !== false && ctx.assetsDir) {
    shots.forEach((shot) => {
      if (!shot.asset) return;
      const rel = shot.asset.slice('assets/'.length);
      const full = path.join(ctx.assetsDir, rel);
      let exists = false;
      try {
        exists = fs.existsSync(full);
      } catch {
        exists = false;
      }
      if (!exists) {
        add('warn', 'missing-asset', `scenes[${shot.idx}].props.src`,
          `dosya yok: ${shot.asset}`,
          `görseli \`${path.dirname(full)}\` altına koy ya da yolu düzelt`);
      }
    });
  }

  // 7) Kontrast: koyu metin koyu zeminde okunmaz. Şema hex biçimini doğrular,
  //    OKUNURLUĞU doğrulamaz.
  const theme = (project && project.theme) || {};
  const meta = (project && project.meta) || {};
  const ratio = contrastRatio(theme.fg || '#ececec', meta.background || '#141414');
  if (ratio !== null && ratio < 4.5) {
    add('warn', 'contrast', 'theme.fg',
      `metin/arka plan kontrastı ${ratio}:1 (WCAG AA eşiği 4.5:1)`,
      '`theme.fg` ile `meta.background` arasındaki farkı aç');
  }

  return issues;
}

/** Göreli parlaklık → WCAG kontrast oranı. Renk çözülemezse null. */
function contrastRatio(fg, bg) {
  const a = luminance(fg);
  const b = luminance(bg);
  if (a === null || b === null) return null;
  const hi = Math.max(a, b);
  const lo = Math.min(a, b);
  return round((hi + 0.05) / (lo + 0.05), 1);
}

function luminance(hex) {
  const m = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(String(hex || ''));
  if (!m) return null;
  let digits = m[1];
  if (digits.length === 3) digits = digits.split('').map((c) => c + c).join('');
  const channels = [0, 2, 4].map((i) => {
    const v = parseInt(digits.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/**
 * Storyboard'u metin olarak yazar (video taslak akışı: "presented in text form").
 * Panelde ve ajan çıktısında okunacak biçim; JSON ikinci dosyada durur.
 */
function toMarkdown(doc) {
  const lines = [];
  lines.push(`# ${doc.title || doc.id || 'storyboard'}`);
  lines.push('');
  lines.push(`\`${doc.width}×${doc.height}\` · ${doc.fps} fps · ${doc.frames} kare · ${doc.seconds} sn`);
  lines.push('');
  lines.push('## Çekim listesi');
  lines.push('');
  lines.push('| # | sahne | tip | zaman | çerçeve | kamera | hareket | metin | cps |');
  lines.push('|---|---|---|---|---|---|---|---|---|');
  doc.shots.forEach((shot) => {
    const text = shot.onScreenText.replace(/\|/g, '\\|').slice(0, 60);
    lines.push(
      `| ${shot.idx} | \`${shot.sceneId}\` | ${shot.sceneType} | ${shot.timecode} `
      + `| ${shot.framing} | ${shot.camIdx} | ${shot.cameraMove} | ${text || '—'} | ${shot.charsPerSec} |`,
    );
  });
  lines.push('');
  lines.push('## Kamera ağacı');
  lines.push('');
  doc.cameras.forEach((cam) => {
    const parent = cam.parentShotIdx === null || cam.parentShotIdx === undefined
      ? 'kök'
      : `ebeveyn çekim ${cam.parentShotIdx}`;
    lines.push(`- **Kamera ${cam.idx}** (${cam.sceneType}) — çekimler: `
      + `${cam.activeShotIdxs.join(', ')} · ${parent}`
      + `${cam.reason ? ` · ${cam.reason}` : ''}`);
  });
  if (doc.priorityShotIdxs.length) {
    lines.push('');
    lines.push(`Önce doğrulanacak çekimler (başka çekimlerin ilk karesini besler): `
      + `${doc.priorityShotIdxs.join(', ')}`);
  }
  lines.push('');
  lines.push('## Süreklilik');
  lines.push('');
  if (doc.issues.length === 0) {
    lines.push('Bulgu yok.');
  } else {
    doc.issues.forEach((issue) => {
      lines.push(`- **${issue.severity}** \`${issue.code}\` ${issue.path} — ${issue.message}`
        + `${issue.hint ? ` → ${issue.hint}` : ''}`);
    });
  }
  lines.push('');
  return lines.join('\n');
}

module.exports = {
  STORYBOARD_VERSION,
  MAX_CHARS_PER_SEC,
  MAX_SHOT_SECONDS,
  MAX_SAME_CAMERA_RUN,
  MAX_SAME_MOTION_RUN,
  FRAMING,
  MOTION_CAMERA,
  sceneText,
  buildStoryboard,
  continuityIssues,
  contrastRatio,
  toMarkdown,
};
