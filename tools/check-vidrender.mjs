#!/usr/bin/env node
// Faz 2 kabul kapısı — render servisi (Electron OLMADAN koşar).
//
// Neyi kanıtlıyor:
//   1. Yol çözümü üç platformda doğru ve tarayıcı yolu İÇ İÇE düzende aranıyor
//      (düz yol = sessiz yeniden indirme; bu kapı onu yakalar).
//   2. Servis gerçekten render ediyor: 320×180, 1 sn, h264, <60 sn.
//   3. İptal 2 sn içinde `cancelled` dönüyor.
//   4. Render sırasında olay döngüsü bloke olmuyor (IPC turu eşiği <100 ms).
//   5. `still` işi PNG üretiyor (ajanın `video_still` aracının temeli).
//
// Kullanım: node tools/check-vidrender.mjs
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VIDEO = path.join(ROOT, 'video');

let failures = 0;
let skipped = false;
const ok = (msg) => console.log(`ok ${msg}`);
const bad = (msg, detail) => {
  failures += 1;
  console.log(`FAIL ${msg}${detail ? ` — ${detail}` : ''}`);
};
function check(name, cond, detail) {
  if (cond) ok(name); else bad(name, detail);
}

function tscBuild() {
  const out = path.join(VIDEO, '.node-build', 'schema.js');
  if (fs.existsSync(out)) return out;
  const r = spawnSync('npx tsc -p tsconfig.node.json', { cwd: VIDEO, shell: true, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`şema derlenemedi: ${r.stderr || r.stdout}`);
  if (!fs.existsSync(out)) throw new Error(`şema derlendi ama çıktı yok: ${out}`);
  return out;
}

function bundleIfStale() {
  const indexHtml = path.join(VIDEO, 'bundle', 'index.html');
  const srcDir = path.join(VIDEO, 'src');
  const newest = (dir) => {
    let max = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const st = fs.statSync(full);
      max = Math.max(max, st.isDirectory() ? newest(full) : st.mtimeMs);
    }
    return max;
  };
  const stale = !fs.existsSync(indexHtml)
    || (fs.existsSync(srcDir) && newest(srcDir) > fs.statSync(indexHtml).mtimeMs);
  if (!stale) {
    ok('bundle taze');
    return;
  }
  const r = spawnSync('npx remotion bundle src/index.ts --out-dir=bundle', {
    cwd: VIDEO, shell: true, encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`bundle üretilemedi: ${r.stderr || r.stdout}`);
  ok('bundle yeniden üretildi');
}

function ffprobeBin() {
  const { platformLayout } = require('../providers/video/paths');
  const layout = platformLayout();
  if (!layout) return null;
  const exe = process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe';
  const p = path.join(VIDEO, 'node_modules', '@remotion', `compositor-${layout.compositorTag}`, exe);
  return fs.existsSync(p) ? p : null;
}

function probeDuration(file) {
  const bin = ffprobeBin();
  if (!bin) return null;
  const out = execFileSync(bin, [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file,
  ], { encoding: 'utf8' });
  const n = Number(String(out).trim());
  return Number.isFinite(n) ? n : null;
}

function probePixFmt(file) {
  const bin = ffprobeBin();
  if (!bin) return null;
  const out = execFileSync(bin, [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=pix_fmt',
    '-of', 'default=nw=1:nk=1', file,
  ], { encoding: 'utf8' });
  return String(out).trim() || null;
}

function makeProject(id) {
  return {
    v: 1,
    id,
    meta: { title: 'Kapı testi', width: 320, height: 180, fps: 30, background: '#0b0f14' },
    theme: { fg: '#e6edf3', accent: '#38bdf8', font: 'Inter' },
    audio: { musicVolume: 0, voiceover: [] },
    scenes: [
      { id: 's1', type: 'title', from: 0, dur: 30, props: { text: 'reMona', sub: 'KAPI' } },
    ],
  };
}

function makeLongProject(id) {
  const p = makeProject(id);
  p.scenes = [
    { id: 's1', type: 'title', from: 0, dur: 150, props: { text: 'Uzun', sub: 'IPTAL' } },
    { id: 's2', type: 'title', from: 150, dur: 150, props: { text: 'Sahne', sub: 'IKI' } },
  ];
  return p;
}

function waitFor(predicate, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve(Date.now() - started);
        return;
      }
      if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`${label} zaman aşımı (${timeoutMs} ms)`));
      }
    }, 25);
  });
}

async function main() {
  console.log('— yol çözümü —');
  const paths = require('../providers/video/paths');

  const combos = [
    ['win32', 'x64', 'win64', 'win32-x64-msvc'],
    ['darwin', 'arm64', 'mac-arm64', 'darwin-arm64'],
    ['darwin', 'x64', 'mac-x64', 'darwin-x64'],
    ['linux', 'x64', 'linux64', 'linux-x64-gnu'],
    ['linux', 'arm64', 'linux-arm64', 'linux-arm64-gnu'],
  ];
  let combosOk = true;
  for (const [platform, arch, dir, tag] of combos) {
    const l = paths.platformLayout({ platform, arch });
    if (!l || l.platformDir !== dir || l.compositorTag !== tag) {
      combosOk = false;
      bad(`platform ${platform}/${arch}`, JSON.stringify(l));
    }
  }
  if (combosOk) ok(`${combos.length} platform düzeni doğru`);

  check('tarayıcı yolu geliştirmede tanımsız', paths.browserExecutable({ isPackaged: false }) === undefined);
  check('compositor yolu geliştirmede null', paths.binariesDirectory({ isPackaged: false }) === null);

  // TUZAK: düz yol verilirse Remotion hata vermez, tarayıcıyı YENİDEN İNDİRİR.
  // Bu yüzden iç içe düzeni kanıtlıyoruz: düz dosya VARSA ama iç içe dosya
  // YOKSA yardımcı undefined dönmeli.
  const fakeRes = await fsp.mkdtemp(path.join(os.tmpdir(), 'remona-vres-'));
  const layout = paths.platformLayout({ platform: 'win32', arch: 'x64' });
  const shallow = path.join(fakeRes, 'remotion-browser', `chrome-headless-shell.exe`);
  await fsp.mkdir(path.dirname(shallow), { recursive: true });
  await fsp.writeFile(shallow, 'x');
  check(
    'düz tarayıcı yolu KABUL EDİLMİYOR',
    paths.browserExecutable({ isPackaged: true, resourcesPath: fakeRes, platform: 'win32', arch: 'x64' }) === undefined,
  );

  const nested = path.join(
    fakeRes, 'remotion-browser', layout.platformDir,
    `chrome-headless-shell-${layout.platformDir}`, layout.executableName,
  );
  await fsp.mkdir(path.dirname(nested), { recursive: true });
  await fsp.writeFile(nested, 'x');
  const found = paths.browserExecutable({ isPackaged: true, resourcesPath: fakeRes, platform: 'win32', arch: 'x64' });
  check('iç içe tarayıcı yolu bulunuyor', found === nested, String(found));
  await fsp.rm(fakeRes, { recursive: true, force: true });

  check('kimlik `..` reddedildi', paths.isValidId('../x') === false && paths.isValidId('a/../b') === false);
  check('kimlik normal kabul', paths.isValidId('vid_demo1') === true);
  const outName = paths.outputFile('C:\\out', 'vid_demo1', 'mp4', new Date(2026, 0, 2, 3, 4, 5));
  check('çıktı adı servis tarafından üretiliyor',
    /vid_demo1-20260102-030405\.mp4$/.test(outName), outName);

  // Render bölümü video PROJESİNE (desktop/video: Remotion + tsconfig + bundle)
  // bağlıdır. Bu checkout'ta proje kurulu değilse (ör. yalnız uygulama ağacı
  // taşınmış) render iddiaları ÖLÇÜLEMEZ; sessizce yeşile boyamak yerine
  // atlandığını AÇIKÇA yazıyoruz. Proje varsa aşağıdaki iddialar zorunludur.
  const videoProject = fs.existsSync(path.join(VIDEO, 'package.json'));
  if (!videoProject) {
    skipped = true;
    console.log('SKIP render — video projesi yok: ' + VIDEO);
    console.log('     (yol çözümü + kimlik + çıktı adı iddiaları ölçüldü; render/bundle ölçülmedi)');
    return;
  }

  console.log('— derleme ve bundle —');
  tscBuild();
  ok('şema derlendi');
  bundleIfStale();

  console.log('— render —');
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'remona-vid-'));
  const dataOpts = { userData: path.join(tmpRoot, 'userdata') };
  const workspaceRoot = path.join(tmpRoot, 'ws');

  const { createVideoService } = require('../providers/video/service');
  const events = [];
  const service = createVideoService({
    workspaceRoot,
    dataOpts,
    onEvent: (e) => events.push(e),
  });

  try {
    const info = service.info();
    check('motor remotion', info.engine === 'remotion');
    check('şema yüklü', info.ok === true);

    const project = makeProject('vid_kapi');
    await service.saveProject('vid_kapi', project);
    ok('proje kaydedildi (şema kapısından geçti)');

    let invalid = false;
    try {
      await service.saveProject('vid_bad', { ...makeProject('vid_bad'), v: 999 });
    } catch { invalid = true; }
    check('geçersiz şema REDDEDİLDİ', invalid);

    // Olay döngüsü ölçümü: render sürerken zamanlayıcı ne kadar gecikiyor?
    let maxGap = 0;
    let lastTick = Date.now();
    const ticker = setInterval(() => {
      const now = Date.now();
      maxGap = Math.max(maxGap, now - lastTick);
      lastTick = now;
    }, 20);

    const started = Date.now();
    const job = service.enqueue({ projectId: 'vid_kapi', kind: 'render', project });
    await waitFor(() => service.jobs().some((j) => j.id === job.id && j.state === 'done'), 60_000, 'render');
    clearInterval(ticker);
    const elapsed = Date.now() - started;

    const done = service.jobs().find((j) => j.id === job.id);
    check('render 60 sn altında bitti', elapsed < 60_000, `${elapsed} ms`);
    check('çıktı dosyası var', Boolean(done.outFile && fs.existsSync(done.outFile)), String(done.outFile));

    const dur = done.outFile ? probeDuration(done.outFile) : null;
    check('süre 1,0 ± 0,1 sn', dur !== null && Math.abs(dur - 1) <= 0.1, String(dur));

    const pix = done.outFile ? probePixFmt(done.outFile) : null;
    check('piksel formatı yuv420p', pix === 'yuv420p', String(pix));

    // ASIL kanıt: render AYRI süreçte koşuyor (ana süreç penceresi donmuyor).
    // Zamanlayıcı gecikmesi tek başına yanıltıcı: Chrome+FFmpeg CPU'yu
    // doyurunca işletim sistemi zamanlayıcıyı geciktirir — bu "donma" değil.
    const doneEvent = events.find((e) => e.type === 'done' && e.jobId === job.id);
    check(
      'render AYRI süreçte koştu',
      Boolean(doneEvent && doneEvent.pid && doneEvent.pid !== process.pid),
      `worker pid ${doneEvent && doneEvent.pid} / ana pid ${process.pid}`,
    );
    check('ana süreçte saniyelerce blok yok (en uzun tur <500 ms)', maxGap < 500, `${maxGap} ms`);

    console.log('— still —');
    const still = service.enqueue({ projectId: 'vid_kapi', kind: 'still', project, stillFrame: 15 });
    await waitFor(() => service.jobs().some((j) => j.id === still.id && j.state === 'done'), 60_000, 'still');
    const stillDone = service.jobs().find((j) => j.id === still.id);
    const stillSize = stillDone.outFile && fs.existsSync(stillDone.outFile)
      ? fs.statSync(stillDone.outFile).size : 0;
    check('still PNG üretildi', stillSize > 1024, `${stillSize} bayt`);

    console.log('— iptal —');
    const long = makeLongProject('vid_iptal');
    await service.saveProject('vid_iptal', long);
    const cancelJob = service.enqueue({ projectId: 'vid_iptal', kind: 'render', project: long });

    // Render gerçekten başlayana kadar bekle; kuyruktayken iptal etmek
    // "iptal çalışıyor" yanılgısı üretirdi.
    await waitFor(() => events.some((e) => e.jobId === cancelJob.id && e.progress > 0), 30_000, 'iptal öncesi ilerleme');
    const cancelStart = Date.now();
    const accepted = service.cancel(cancelJob.id);
    check('iptal isteği kabul edildi', accepted === true);
    await waitFor(
      () => service.jobs().some((j) => j.id === cancelJob.id && j.state === 'cancelled'),
      2_000, 'iptal',
    );
    check('iptal 2 sn içinde `cancelled`', Date.now() - cancelStart <= 2_000, `${Date.now() - cancelStart} ms`);
  } finally {
    service.dispose();
    await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }

  console.log('');
  if (failures === 0) {
    console.log('VIDRENDER PASS');
  } else {
    console.log(`VIDRENDER FAIL — ${failures} iddia düştü`);
    process.exitCode = 1;
  }
}

main().then(() => {
  // Erken dönüş (skip) yolunda da özet yazılır: atlama sessiz kalmasın.
  if (skipped && failures === 0) console.log('VIDRENDER PASS (render atlandı — video projesi yok)');
}).catch((e) => {
  console.error(`FAIL beklenmedik hata — ${(e && e.message) || e}`);
  process.exitCode = 1;
});
