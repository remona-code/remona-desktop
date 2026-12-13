// design_preview — Electron harness.
//
// Neden ayrı bir Electron girişi: `design_preview` GERÇEK bir pencere açar ve
// kare alır; bunu node altında sınamak mümkün değil (node'da `require('electron')`
// yol dizesi verir). Bu yüzden check iki katmanlı:
//   tools/designpreview-check.mjs (node)  → saf mantık + harness'ı başlatır
//   bu dosya (electron)                   → gerçek render, capturePage, PNG
//
// Sözleşme: sonucu `__RESULT__` ile başlayan TEK bir JSON satırı olarak yazar.
// Böylece node tarafı stdout'u ayrıştırmak zorunda kalmaz.
//
// Elle de koşulabilir:  npx electron tools/fixtures/designpreview/harness.cjs
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { app } = require('electron');
const dp = require(path.join(__dirname, '..', '..', '..', 'providers', 'design-preview.js'));

const claims = [];
function ok(claim) { claims.push({ ok: true, claim, detail: '' }); }
function bad(claim, detail) { claims.push({ ok: false, claim, detail: String(detail == null ? '' : detail).slice(0, 300) }); }

function expect(cond, claim, detail) {
  if (cond) ok(claim); else bad(claim, detail);
}

// Kısa ama gerçek bir sayfa: yazı tipi, görsel, taşacak kadar uzun gövde.
// `full_page` iddiası bu uzunluk olmadan sınanamaz.
const TALL_HTML = `<!doctype html><html lang="tr"><head><meta charset="utf-8">
<title>onizleme</title>
<style>
  :root { --ink: #0f172a; --muted: #64748b; --brand: #2563eb; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, sans-serif; color: var(--ink); }
  header { padding: 28px 32px; border-bottom: 1px solid #e2e8f0; display: flex; gap: 12px; align-items: center; }
  .dot { width: 28px; height: 28px; border-radius: 8px; background: var(--brand); }
  h1 { font-size: 20px; margin: 0; }
  main { padding: 32px; display: grid; gap: 24px; grid-template-columns: repeat(3, 1fr); }
  @media (max-width: 720px) { main { grid-template-columns: 1fr; } }
  .card { border: 1px solid #e2e8f0; border-radius: 12px; padding: 20px; }
  .card p { color: var(--muted); margin: 8px 0 0; }
  .band { height: 640px; background: linear-gradient(180deg, #eff6ff, #dbeafe); }
</style></head>
<body>
  <header><div class="dot"></div><h1>Önizleme sayfası</h1></header>
  <main>
    <div class="card"><strong>Bir</strong><p>Kart metni.</p></div>
    <div class="card"><strong>İki</strong><p>Kart metni.</p></div>
    <div class="card"><strong>Üç</strong><p>Kart metni.</p></div>
  </main>
  <div class="band"></div>
  <div class="band" style="background:#f1f5f9"></div>
</body></html>`;

// Bozuk HTML: Chromium her zaman bir şey çizer — burada beklenen DAVRANIŞ,
// çökmek değil, kare üretmeye devam etmek (s2c'nin kuralı: vaat değil, kanıt).
const BROKEN_HTML = '<!doctype html><html><body><div><p>kapanmamış<span>etiketler';

async function main() {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-dp-'));
  const outDir = path.join(workspace, '.remona', 'previews');
  const outside = path.join(os.tmpdir(), 'remona-dp-outside-' + Date.now() + '.html');
  const pageFile = path.join(workspace, 'index.html');

  try {
    fs.writeFileSync(pageFile, TALL_HTML, 'utf8');
    fs.writeFileSync(outside, TALL_HTML, 'utf8');

    // ---- 1. ortam ----
    expect(dp.desktopAvailable() === true, 'Electron var: desktopAvailable() true');

    // ---- 2. saf mantık: görünüm ölçüleri ----
    const vps = dp.normalizeViewports([
      { name: 'masaustu', width: 1440, height: 900 },
      { name: 'mobil', width: 390, height: 844 },
    ]);
    expect(vps.length === 2 && vps[0].width === 1440 && vps[1].width === 390,
      'normalizeViewports iki görünümü koruyor');

    const clamped = dp.normalizeViewports([{ name: 'dev', width: 99999, height: 1 }]);
    expect(clamped[0].width <= 3840 && clamped[0].height >= 240,
      'normalizeViewports aşırı ölçüleri kırpıyor',
      JSON.stringify(clamped[0]));

    const dup = dp.normalizeViewports([{ name: 'x', width: 800, height: 600 }, { name: 'x', width: 800, height: 600 }]);
    expect(dup[0].name !== dup[1].name, 'normalizeViewports yinelenen adı benzersizleştiriyor', JSON.stringify(dup.map((v) => v.name)));

    expect(dp.normalizeViewports([]).length === 2 && dp.normalizeViewports(null).length === 2,
      'görünüm verilmezse masaüstü + mobil varsayılanı geliyor');

    // ---- 3. gerçek render: dosyadan ----
    const fileRun = await dp.renderPreviews({
      abs_path: pageFile,
      root: workspace,
      out_dir: outDir,
      viewports: [{ name: 'masaustu', width: 1440, height: 900 }],
    });
    expect(fileRun.ok === true, 'geçerli HTML render edildi', fileRun.error);
    const shot = fileRun.ok && fileRun.shots && fileRun.shots[0];
    expect(!!shot, 'render sonucu bir kare döndürdü', JSON.stringify(fileRun).slice(0, 200));
    expect(!!shot && shot.bytes > 0, 'PNG bayt üretti (> 0)', shot && String(shot.bytes));
    expect(!!shot && fs.existsSync(shot.path) && fs.statSync(shot.path).size > 0,
      'PNG diske yazıldı ve boş değil', shot && shot.path);
    expect(!!shot && shot.width === 1440, 'masaüstü karesi 1440 genişliğinde', shot && String(shot.width));
    expect(!!shot && /^data:image\/png;base64,/.test(shot.dataUrl),
      'modele dönecek data URL üretildi');

    // PNG gerçekten PNG mi (ilk 8 bayt imza)?
    if (shot && fs.existsSync(shot.path)) {
      const head = fs.readFileSync(shot.path).subarray(0, 8);
      const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      expect(head.equals(sig), 'dosya geçerli PNG imzasıyla başlıyor', head.toString('hex'));
    }

    // ---- 4. iki görünüm birlikte (varsayılan yol) ----
    const dbl = await dp.renderPreviews({ abs_path: pageFile, root: workspace, out_dir: outDir });
    expect(dbl.ok === true && dbl.shots.length === 2, 'varsayılan çağrı iki kare üretti',
      dbl.ok ? String(dbl.shots.length) : dbl.error);
    expect(dbl.ok && dbl.shots[1].width === 390, 'ikinci kare mobil genişliğinde (390)',
      dbl.ok && String(dbl.shots[1].width));
    expect(dbl.ok && dbl.shots[0].path !== dbl.shots[1].path, 'iki kare ayrı dosyalara yazıldı');

    // ---- 5. full_page: sayfa görünümden uzun ----
    const tall = await dp.renderPreviews({
      abs_path: pageFile,
      root: workspace,
      out_dir: outDir,
      full_page: true,
      viewports: [{ name: 'tam', width: 1200, height: 600 }],
    });
    expect(tall.ok === true, 'full_page render edildi', tall.error);
    expect(tall.ok && tall.shots[0].height > 600, 'full_page görünümden uzun bir kare verdi',
      tall.ok && String(tall.shots[0].height));

    // ---- 5b. ölçek belirlenimi: aynı kod her makinede aynı pikseli vermeli ----
    // Ekran %125/%150 DPI olabilir; çıktı CSS pikseline sabitlendiği için
    // `scale:2` bir 1440 görünümde HER ZAMAN 2880 vermeli.
    const dbl2 = await dp.renderPreviews({
      abs_path: pageFile,
      root: workspace,
      out_dir: outDir,
      scale: 2,
      viewports: [{ name: 'olcek2', width: 1440, height: 900 }],
    });
    expect(dbl2.ok === true && dbl2.shots[0].width === 2880,
      'ölçek 2 → tam olarak 2880 px (ekran DPI çarpanından bağımsız)',
      dbl2.ok ? String(dbl2.shots[0].width) : dbl2.error);
    expect(dbl2.ok && typeof dbl2.shots[0].dpr === 'number' && dbl2.shots[0].dpr > 0,
      'kare hangi DPI çarpanıyla alındığını bildiriyor',
      dbl2.ok && String(dbl2.shots[0].dpr));

    // ---- 6. ham HTML (dosyasız) ----
    const htmlRun = await dp.renderPreviews({
      html: '<html><body style="background:#123456"><h1>merhaba</h1></body></html>',
      root: workspace,
      out_dir: outDir,
      viewports: [{ name: 'kucuk', width: 400, height: 300 }],
    });
    expect(htmlRun.ok === true && htmlRun.shots[0].bytes > 0, 'ham HTML de render edildi',
      htmlRun.ok ? 'ok' : htmlRun.error);

    // ---- 7. bozuk HTML: çökmemeli ----
    const broken = await dp.renderPreviews({
      html: BROKEN_HTML,
      root: workspace,
      out_dir: outDir,
      viewports: [{ name: 'bozuk', width: 500, height: 400 }],
    });
    expect(broken.ok === true && broken.shots[0].bytes > 0,
      'bozuk HTML çökmeden kare üretti', broken.ok ? 'ok' : broken.error);

    // ---- 8. olumsuz iddialar: hata döner, FIRLATMAZ ----
    const missing = await dp.renderPreviews({ abs_path: path.join(workspace, 'yok.html'), root: workspace, out_dir: outDir });
    expect(missing.ok === false && /dosya yok/.test(String(missing.error)),
      'olmayan dosya tipli hata döndürdü', JSON.stringify(missing).slice(0, 160));

    const outsideRun = await dp.renderPreviews({ abs_path: outside, root: workspace, out_dir: outDir });
    expect(outsideRun.ok === false && /dışına çıkıyor/.test(String(outsideRun.error)),
      'çalışma alanı DIŞINDAKİ yol reddedildi', JSON.stringify(outsideRun).slice(0, 200));

    const traversal = await dp.renderPreviews({ file: '../../../../etc/passwd', root: workspace, out_dir: outDir });
    expect(traversal.ok === false, 'göreli kaçış (../..) reddedildi', JSON.stringify(traversal).slice(0, 160));

    const empty = await dp.renderPreviews({ root: workspace, out_dir: outDir });
    expect(empty.ok === false && /girdi yok/.test(String(empty.error)),
      'girdi verilmezse açıklayıcı hata döndü', JSON.stringify(empty).slice(0, 160));

    const noRoot = await dp.renderPreviews({ abs_path: pageFile, out_dir: outDir });
    expect(noRoot.ok === false && /kök/.test(String(noRoot.error)),
      'root verilmezse yol sınırlaması reddediyor', JSON.stringify(noRoot).slice(0, 160));

    // ---- 9. sızıntı: hiçbir pencere kalmadı ----
    await new Promise((r) => setTimeout(r, 300));
    const remaining = require('electron').BrowserWindow.getAllWindows().length;
    expect(remaining === 0, 'tüm pencereler kapatıldı (süreç sızıntısı yok)', String(remaining) + ' pencere açık');

    // ---- 10. temizlik: dönen dosyalar budanıyor ----
    const many = path.join(workspace, 'budama');
    fs.mkdirSync(many, { recursive: true });
    for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(many, 'p' + i + '.png'), 'x');
    await dp.prunePreviews(many, 2);
    const left = fs.readdirSync(many).filter((n) => /\.png$/i.test(n)).length;
    expect(left === 2, 'prunePreviews fazla kareleri siliyor', String(left) + ' kaldı');
  } catch (err) {
    bad('harness beklenmedik hata', (err && err.stack) || err);
  } finally {
    try { fs.rmSync(workspace, { recursive: true, force: true }); } catch { /* yoksay */ }
    try { fs.unlinkSync(outside); } catch { /* yoksay */ }
  }

  const failed = claims.filter((c) => !c.ok);
  process.stdout.write('__RESULT__' + JSON.stringify({
    passed: claims.length - failed.length,
    total: claims.length,
    claims,
  }) + '\n');
  // Açık pencere kalırsa Electron kendiliğinden çıkmaz; sonucu yazdıktan sonra
  // zorla çıkıyoruz ki check askıda kalmasın.
  app.exit(failed.length ? 1 : 0);
}

// window-all-closed varsayılanı bazı platformlarda uygulamayı erken kapatır;
// sonucu yazmadan çıkmayı engelle.
app.on('window-all-closed', () => { /* çıkışı biz yönetiyoruz */ });
app.whenReady().then(main).catch((err) => {
  bad('uygulama hazır olamadı', (err && err.stack) || err);
  process.stdout.write('__RESULT__' + JSON.stringify({ passed: 0, total: claims.length, claims }) + '\n');
  app.exit(1);
});
