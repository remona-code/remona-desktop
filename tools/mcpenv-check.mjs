#!/usr/bin/env node
// K7b — MCP env sızıntı engeli kapısı (mimari set 06 §3 karşılığı).
//
// Ölçüt: stdio MCP sunucusuna verilen alt süreç ortamı
//   (a) ana süreç ortamını BÜTÜNÜYLE devralmaz (yalnız allowlist iskeleti),
//   (b) REMONA_ öneki taşıyan uygulama değişkenlerinin hiçbiri geçmez,
//   (c) kullanıcının açık env (VAR genişletmeli) eklenir.
// Alt süreç GERÇEKTEN koşar ve kendi gördüğü ortamı sıfırdan okur: davranış
// ölçümü, kaynak okuma değil.
//
// Duyarlılık: eski davranışı ({...process.env}) imitasyonda birirleyen kopya
// karşılaştırması — kapı, düzeltme kaldırıldığında kırmızıya dönecek farkı
// ölçebilmek zorundadır.
'use strict';

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createRequire } from 'node:module';

const _req = createRequire(import.meta.url);
const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const M = _req('' + path.join(ROOT, 'providers/mcp.js'));

let n = 0;
let bad = 0;
const check = (label, cond) => { n++; if (cond) console.log('ok ' + label); else { bad++; console.log('BASARISIZ ' + label); } };

const SECRET = 'topsecret-remona-env-gate';
process.env.REMONA_MCP_TEST_SECRET = SECRET; // ana sürecin "sır" taşıyıcısı
const OUTSIDE = 'WT_SESSION';
process.env[OUTSIDE] = 'wt-gate-noise';

const merged = M.childEnvFor({
  GOTCHA1: 'kullanici-degeri',
  REMONA_TOKEN: 'leak',
  REMONA_mixed: 'leak2',
  GREET2: 'harici ${REMONA_MCP_TEST_SECRET} ekleme',
});

check('K7b env: REMONA_ önekli ana süreç değişkeni alt ortama sızmaz', merged.REMONA_MCP_TEST_SECRET === undefined);
check('K7b env: REMONA_ önekli KULLANICI env anahtarı da geçmez (harf duyarlı değil)', merged.REMONA_TOKEN === undefined && merged.REMONA_mixed === undefined);
const canonMerge = (obj, want) => Object.keys(obj).find((k) => k.toLowerCase() === want.toLowerCase());
check('K7b env: allowlist iskeleti korunur (SystemRoot + PATH + PATHEXT)',
  typeof merged[canonMerge(merged, 'SystemRoot')] === 'string'
  && typeof merged[canonMerge(merged, 'PATH')] === 'string'
  && typeof merged[canonMerge(merged, 'PATHEXT')] === 'string');
check('K7b env: kullanıcı env korunur', merged.GOTCHA1 === 'kullanici-degeri');
check('K7b env: güzel durmuş kullanıcı env değeri ${VAR} genişletmesinden geçer',
  typeof merged.GREET2 === 'string' && merged.GREET2.includes('ekleme') && merged.GREET2.includes('${') === false);
check('K7b env: allowlist dışı ana süreç değişkeni (WT_SESSION) devralınmaz', merged[OUTSIDE] === undefined);

const spec = M.spawnSpecFor(process.execPath, ['-e', 'process.stdout.write("ok")'], { GOTCHA1: 'g' }, '');
check('K7b spawn: spawnSpecFor env cikisi childEnvFor sonucudur (REMONA yok)',
  spec.env && spec.env.REMONA_MCP_TEST_SECRET === undefined && spec.env.GOTCHA1 === 'g');

// GERÇEK alt süreç — kendi gördüğü ortamı JSON olarak yazar.
const childEnv = await new Promise((resolve, reject) => {
  const script = 'process.stdout.write(JSON.stringify({'
    + 'r: process.env.REMONA_MCP_TEST_SECRET || null,'
    + 's: process.env[' + JSON.stringify(OUTSIDE) + '] || null,'
    + 'p: typeof process.env.PATH === "string",'
    + 'g: process.env.GOTCHA1 || null}))';
  const sp2 = M.spawnSpecFor(process.execPath, ['-e', script], { GOTCHA1: 'g' }, '');
  const child = spawn(process.execPath, sp2.argv, {
    cwd: sp2.cwd || undefined,
    env: sp2.env,
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let buf = '';
  child.stdout.on('data', (d) => { buf += d; });
  child.on('close', (code) => {
    try { resolve(JSON.parse(buf)); }
    catch (e) { reject(new Error('alt süreç okunamadı (kod ' + code + '): ' + buf)); }
  });
  child.on('error', reject);
});
check('K7b spawn: alt süreç REMONA sırını GÖRMEZ (gerçek ölçüm)', childEnv.r === null);
check('K7b spawn: alt süreç allowlist dışı değişkeni GÖRMEZ (WT_SESSION)', childEnv.s === null);
check('K7b spawn: alt süreç PATH görür ve kullanıcı env geçer', childEnv.p === true && childEnv.g === 'g');

// Duyarlılık: eski yayma davranışının kopyası — kapının ölçtüğü fark gerçek.
const legacyMerge = { ...process.env, GOTCHA1: 'g' };
check('K7b DUYARLILIK: eski {...process.env} davranışı sızıntıyı taşır; kapı farkı ölçer',
  legacyMerge.REMONA_MCP_TEST_SECRET === SECRET && merged.REMONA_MCP_TEST_SECRET === undefined);

console.log(`\n— ${n - bad}/${n}`);
process.exit(bad ? 1 : 0);
