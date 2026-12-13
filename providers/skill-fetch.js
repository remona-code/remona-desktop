// reMona — uzak beceri indirme (masaüstü `remote_skill_downloaded` eşi).
//
// NEDEN: beceriler bugün yalnız yerel klasörlerden geliyor. masaüstü uzak bir
// paketten beceri çekip `masaüstü/event/remote_skill_downloaded` yayınlıyor.
// Bizde indirme KENDİ SINIRLARIYLA yapılır:
//
//   · YALNIZ `https://` — http/`file:`/`data:` reddedilir.
//   · `POST` YOK: yalnız GET (indirme tek yönlü okuma).
//   · sha256 ZORUNLU: özet verilmezse ya da uyuşmazsa YAZILMAZ.
//   · Boyut tavanı (256 KiB): sunucu "sonsuz" akıtamaz.
//   · İndirilen dosya `skill-trust.js` denetiminden geçmeden ETKİNLEŞMEZ:
//     'ask' güven düzeyiyle yazılır — ilk kullanımda kullanıcı onaylar.
//
// Test edilebilirlik: `get(url)` enjekte edilebilir (bu durumda ağ yoktur).

'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

const MAX_BYTES = 256 * 1024;
const ALLOWED_HOST_SUFFIX = '';

function sha256Hex(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

// verifySha256 — beklenen özet ile eşleşme (büyük/küçük harf duyarsız).
function verifySha256(bytes, expected) {
  const want = String(expected || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(want)) return false;
  return sha256Hex(bytes) === want;
}

// httpsGet — sınırlı boyutlu GET. Yönlendirme YOK (SSRF yüzeyi büyümesin).
function httpsGet(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 15000 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error('HTTP ' + res.statusCode));
        return;
      }
      const chunks = [];
      let total = 0;
      res.on('data', (c) => {
        total += c.length;
        if (total > MAX_BYTES) {
          res.destroy();
          reject(new Error(`yanıt çok büyük (> ${MAX_BYTES} bayt)`));
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('timeout', () => { req.destroy(new Error('zaman aşımı')); });
    req.on('error', reject);
  });
}

// fetchSkillFile — tek dosya (SKILL.md) indirir ve DOĞRULADIKTAN sonra yazar.
//
// Döner: { ok, path?, bytes?, sha256?, error? }
async function fetchSkillFile({ url, sha256, destRoot, name, get } = {}) {
  const u = String(url || '');
  if (!/^https:\/\//i.test(u)) return { ok: false, error: 'yalnız https:// adresleri indirilebilir' };
  const want = String(sha256 || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(want)) return { ok: false, error: 'sha256 (64 hex) zorunlu' };
  const dest = String(destRoot || '');
  if (!dest) return { ok: false, error: 'hedef kök gerekli' };
  const dirName = String(name || '').trim().replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 80);
  if (!dirName || dirName === '.' || dirName === '..') return { ok: false, error: 'geçersiz beceri adı' };

  let bytes;
  try {
    bytes = await (typeof get === 'function' ? get(u) : httpsGet(u));
  } catch (e) {
    return { ok: false, error: 'indirme hatası: ' + String((e && e.message) || e) };
  }
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes || ''), 'utf8');
  if (buf.length > MAX_BYTES) return { ok: false, error: `dosya çok büyük (> ${MAX_BYTES} bayt)` };
  if (!verifySha256(buf, want)) {
    return { ok: false, error: 'sha256 uyuşmuyor — dosya YAZILMADI', sha256: sha256Hex(buf) };
  }
  // Yalnız SKILL.md kabul edilir: gelen içerik gerçekten beceri belgesi mi?
  if (!/^---[\s\S]*?\n---/.test(buf.toString('utf8'))) {
    return { ok: false, error: 'frontmatter yok — beceri belgesi değil' };
  }
  const dir = path.join(dest, dirName);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'SKILL.md');
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, file);
    // Güven: indirilen içerik 'ask' ile başlar (skill-trust onayı olmadan etkin değil).
    fs.writeFileSync(path.join(dir, '.remona-remote.json'), JSON.stringify({
      source: u, sha256: want, fetchedAt: Date.now(), trust: 'ask',
    }, null, 2));
    return { ok: true, path: file, bytes: buf.length, sha256: want, trust: 'ask' };
  } catch (e) {
    return { ok: false, error: 'yazılamadı: ' + String((e && e.message) || e) };
  }
}

module.exports = {
  MAX_BYTES,
  ALLOWED_HOST_SUFFIX,
  sha256Hex,
  verifySha256,
  httpsGet,
  fetchSkillFile,
};
