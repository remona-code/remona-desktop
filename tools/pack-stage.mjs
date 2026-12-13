#!/usr/bin/env node
// prepare:package — paketleme için DSH runtime aynası üretir.
//
// Neden: electron-builder, tüm ağaçlarda `node_modules/**` dizinlerini
// varsayılan olarak dışlar (`!**/node_modules/**`); extraResources filtresiyle
// bile geri alınamıyor. Çözüm: paket aynasında `node_modules` dizinini `nm`
// adına taşımak; uygulama ilk açılışta `node_modules` → `nm` bağını kurar
// (providers/dsh-paths.js). `/nm` gerçek ağaçtır (runtime'da symlink yok).
//
// Kullanım: node tools/pack-stage.mjs [--quiet]
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'resources', 'runtime');
const OUT = path.join(ROOT, 'build', 'dsh-runtime');
const quiet = process.argv.includes('--quiet');

if (!fs.existsSync(path.join(SRC, 'dsh-runtime.json'))) {
  console.error('prepare:package — runtime yok (önce dsh:runtime-copy)');
  process.exit(1);
}
const t0 = Date.now();
if (fs.existsSync(OUT)) fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

let copied = 0;
let bytes = 0;
function copy(src, dst) {
  const st = fs.lstatSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const ent of fs.readdirSync(src)) copy(path.join(src, ent), path.join(dst, ent));
    return;
  }
  fs.copyFileSync(src, dst);
  copied += 1;
  bytes += st.size;
}

for (const ent of fs.readdirSync(SRC)) {
  if (ent === 'node_modules') continue;
  copy(path.join(SRC, ent), path.join(OUT, ent));
}
// node_modules → nm (electron-builder dışlamasından kaçınmak için).
copy(path.join(SRC, 'node_modules'), path.join(OUT, 'nm'));

if (!quiet) {
  console.log(`prepare:package — ${copied} dosya · ${(bytes / 1024 / 1024).toFixed(1)} MB → ${path.relative(ROOT, OUT)} · ${((Date.now() - t0) / 1000).toFixed(1)} sn`);
}
