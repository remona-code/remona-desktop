// reMona — çalışma alanı talimat dosyaları zinciri (ANA SÜREÇ).
// Öncelik: AGENTS.md > .rules (ilk eşleşen kazanır).
// Boyut tavanı vardır: talimat dosyası bağlamı tüketmez.
// Yan etki: yalnız okur.

'use strict';

const fs = require('fs');
const path = require('path');

// INSTRUCTION_FILES — öncelik sırası (ilk kazanan).
const INSTRUCTION_FILES = [
  'AGENTS.md',
  'REMONA.md',
  '.rules',
];

// Her dosya için kullanıcıya gösterilecek genel kaynak etiketi.
const INSTRUCTION_SOURCES = {
  'AGENTS.md': 'reMona / Agents',
  'REMONA.md': 'reMona Project Instructions',
  '.rules': 'Workspace Rules (.rules)',
};

const MAX_BYTES = 64 * 1024;

// listInstructionFiles — kökte HANGİLERİ var (öncelik sırasıyla).
function listInstructionFiles(root) {
  const dir = String(root == null ? '' : root);
  if (!dir) return [];
  const out = [];
  for (const name of INSTRUCTION_FILES) {
    const abs = path.join(dir, name);
    try {
      const st = fs.statSync(abs);
      if (!st.isFile()) continue;
      out.push({ name, path: abs, size: st.size, source: INSTRUCTION_SOURCES[name] || name });
    } catch { /* yok */ }
  }
  return out;
}

// readInstructions — kazanan talimat dosyasını okur.
//
// Döner:
//   { found: false, files: [] }                          → talimat yok
//   { found: true, name, source, text, files, truncated } → kazanan okundu
//
// `files` TÜM bulunanları listeler (arayüz "3 talimat dosyası bulundu, 1'i
// kullanıldı" diyebilsin) — sessiz kayıp olmasın.
function readInstructions(root) {
  const files = listInstructionFiles(root);
  if (!files.length) return { found: false, files: [] };

  const winner = files[0];
  let text = '';
  let truncated = false;
  try {
    const buf = fs.readFileSync(winner.path);
    if (buf.length > MAX_BYTES) {
      text = buf.slice(0, MAX_BYTES).toString('utf8');
      truncated = true;
    } else {
      text = buf.toString('utf8');
    }
  } catch (e) {
    return { found: false, files, error: String((e && e.message) || e) };
  }

  return {
    found: true,
    name: winner.name,
    source: winner.source,
    path: winner.path,
    text,
    truncated,
    files,
    // Kullanılmayan dosyalar: kullanıcı hangi talimatının yok sayıldığını bilsin.
    ignored: files.slice(1).map((f) => f.name),
  };
}

// instructionsBlock — sistem istemine girecek bölüm. Talimat yoksa '' döner
// (istem değişmez — bugünkü davranış korunur).
function instructionsBlock(root, opts = {}) {
  const r = readInstructions(root);
  if (!r.found) return '';
  const lines = [];
  lines.push(`## Çalışma alanı talimatları`);
  lines.push('');
  lines.push(`Talimat kaynağı: ${r.name} (${r.source})`);
  if (r.truncated) {
    lines.push(`NOT: dosya ${Math.round(MAX_BYTES / 1024)} KiB'te kesildi — tamamı okunmadı.`);
  }
  if (Array.isArray(r.ignored) && r.ignored.length && opts.reportIgnored !== false) {
    lines.push(`Yok sayılan diğer talimat dosyaları (ilk eşleşen kazanır): ${r.ignored.join(', ')}`);
  }
  lines.push('');
  lines.push(r.text.trim());
  return lines.join('\n');
}

// instructionsSummary — arayüz/araç çıktısı için tek satır özet.
function instructionsSummary(root) {
  const files = listInstructionFiles(root);
  if (!files.length) return 'talimat dosyası yok';
  if (files.length === 1) return `${files[0].name} kullanılıyor (${files[0].source})`;
  return `${files[0].name} kullanılıyor (${files[0].source}); yok sayılan: ${files.slice(1).map((f) => f.name).join(', ')}`;
}

module.exports = {
  INSTRUCTION_FILES,
  INSTRUCTION_SOURCES,
  MAX_BYTES,
  listInstructionFiles,
  readInstructions,
  instructionsBlock,
  instructionsSummary,
};
