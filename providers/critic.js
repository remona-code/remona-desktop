// reMona — koşu sonu kanıt denetçisi ("critic", ANA SÜREÇ, saf katman).
//
// NEDEN: `finish` aracı yalnız bir ÖZET metni alır. Model "düzelttim, testler
// geçti" yazıp hiçbir dosya değiştirmemiş olabilir; kullanıcı bunu ancak elle
// kontrol ederek anlar. OpenHands'ın `critic/impl/` yaklaşımı: koşunun SONUNDA
// iddia ile kanıtı karşılaştır (boş yama denetimi).
//
// Denetim üç soru sorar:
//   1) Özet DEĞİŞİKLİK iddia ediyor mu? → yazan araç çağrısı var mı?
//   2) Özet DOĞRULAMA iddia ediyor mu ("testler geçti")? → GEÇEN test kanıtı
//      var mı? (Başarılı kabuk çağrısı tek başına kanıt DEĞİLDİR; B02.)
//   3) Dosya değişti mi? → özet değişen dosyaları adlandırıyor mu?
//
// Bu bir YARGIÇ değil, uyarıcıdır: çıktı kullanıcıya ve `finish` özetine
// eklenir. Koşuyu öldürmez (yanlış pozitif pahalıya gelir); yalnız "kanıtsız
// iddia" ve "sessiz değişiklik" işaretlenir.

'use strict';

const presets = require('./presets');

// ── iddia algılama ──────────────────────────────────────────────────────────

// Değişiklik iddiası: geçmiş zamanda yapılmış iş. Yalnız OLUMLU kalıplar
// sayılır — "değiştirmedim", "gerekmedi" gibi olumsuzlar dışarıda kalır.
const CHANGE_CLAIM_RES = [
  /\b(değiştirdim|değiştirildi|değişiklik yapıldı|düzenledim|düzenlendi|güncelledim|güncellendi)\b/i,
  /\b(ekledim|eklendi|oluşturdum|oluşturuldu|yazdım|yazıldı|sildim|silindi|taşıdım|taşındı)\b/i,
  /\b(uyguladım|uygulandı|düzelttim|düzeltildi|onardım|onarıldı|kurdum|kuruldu)\b/i,
  /\b(implemented|added|created|fixed|updated|changed|refactored|removed|deleted)\b/i,
];

// Doğrulama iddiası: test/lint/derleme sonucu.
const TEST_CLAIM_RES = [
  /\b(testler? (geçti|geçiyor|başarılı)|tüm testler)\b/i,
  /\b(doğrulandı|doğruladım|doğrulama (yapıldı|başarılı))\b/i,
  /\b(lint (temiz|geçti)|derleme (başarılı|geçti)|build (başarılı|ok))\b/i,
  /\b(tests? pass(ed|ing)?|all tests|verified|validated)\b/i,
];

// Olumsuzlama: iddia cümlesini geçersiz kılan yakınlıktaki sözcükler.
const NEGATION_RE = /\b(değiştirmedim|dokunmadım|yapmadım|etmedim|gerekmedi|değişiklik yok|değişmedi|hiçbir şey|not changed|no changes?)\b/i;

function anyMatch(text, res) {
  return res.some((re) => re.test(text));
}

// detectClaims — özetin ne iddia ettiği. `negated: true` ise iddia sayılmaz.
function detectClaims(summary) {
  const text = String(summary == null ? '' : summary);
  const negated = NEGATION_RE.test(text);
  const change = anyMatch(text, CHANGE_CLAIM_RES) && !negated;
  const test = anyMatch(text, TEST_CLAIM_RES) && !negated;
  return { change, test, negated };
}

// ── kanıt toplama ───────────────────────────────────────────────────────────

// collectEvidence — araç çağrılarından kanıt özeti.
// `status` 'ok'/'done' olan çağrılar sayılır: reddedilen ya da düşen çağrı
// kanıt değildir (bu ayrım olmadan "denendi" ile "yapıldı" karışırdı).
//
// TEST KANITI (B02): yalnız `providers/test-result.js` kaydı taşıyan ve
// `kind:'test'` olan çağrılar dikkate alınır. `shells` sayımı korunur ama
// artık "testler geçti" iddiasına kanıt SAYILMAZ — başarılı `ls` test kanıtı
// değildir. Son test sonucu (çağrı sırasına göre) belirleyicidir.
function collectEvidence(toolCalls) {
  const calls = Array.isArray(toolCalls) ? toolCalls : [];
  const ok = (c) => c && (c.status === 'ok' || c.status === 'done');
  const writeTools = new Set(presets.WRITE_CORE);
  const writes = [];
  for (const c of calls) {
    if (!ok(c) || !writeTools.has(String(c.name || ''))) continue;
    writes.push({ name: c.name, path: extractPath(c.args) });
  }
  const shells = calls.filter((c) => ok(c) && (c.name === 'bash' || c.name === 'shell'));
  const reads = calls.filter((c) => ok(c) && String(c.name || '').startsWith('read_'));
  const tests = calls.filter((c) => c && c.testResult
    && typeof c.testResult === 'object'
    && c.testResult.kind === 'test');
  return { calls: calls.length, writes, shells, reads: reads.length, tests };
}

// extractPath — argümandan hedef yolu çıkarır (string ya da nesne).
function extractPath(args) {
  let a = args;
  if (typeof a === 'string') {
    try { a = JSON.parse(a); } catch { a = null; }
  }
  if (!a || typeof a !== 'object') return '';
  const p = a.path || a.file || a.file_path || a.target || '';
  return String(p).replace(/\\/g, '/');
}

// mentionsPath — özet, yolun dosya adını (ya da tam yolunu) anıyor mu?
function mentionsPath(summary, path) {
  const text = String(summary == null ? '' : summary);
  const p = String(path || '').trim();
  if (!p) return false;
  if (text.includes(p)) return true;
  const base = p.split('/').pop();
  return !!base && base.length > 2 && text.includes(base);
}

// ── denetim ─────────────────────────────────────────────────────────────────

const SEVERITY_RANK = { info: 0, warn: 1, fail: 2 };

// audit — koşu sonu denetimi.
//
// Girdi: { summary, toolCalls, mode }
// Döner: { verdict: 'ok'|'warn'|'fail', issues:[{code,severity,message}],
//          counts:{writes,shells,reads,calls}, claims }
function audit(input) {
  const src = input && typeof input === 'object' ? input : {};
  const summary = String(src.summary == null ? '' : src.summary);
  const ev = collectEvidence(src.toolCalls);
  const claims = detectClaims(summary);
  const issues = [];

  // 1) Değişiklik iddiası var, yazan araç çağrısı yok → kanıtsız iddia.
  if (claims.change && ev.writes.length === 0) {
    issues.push({
      code: 'unsupported-change',
      severity: 'fail',
      message: 'Özet değişiklik iddia ediyor ama bu koşuda hiçbir dosya yazılmadı/ düzenlenmedi. Kanıt yok.',
    });
  }

  // 2) Doğrulama iddiası var, GEÇEN test kanıtı yok → kanıtsız doğrulama.
  //    Başarılı kabuk çağrısı (ls, build, git status…) tek başına kanıt
  //    değildir: test komutu tanınmalı ve testler gerçekten geçmeli (B02).
  if (claims.test) {
    const last = ev.tests.length ? ev.tests[ev.tests.length - 1].testResult : null;
    if (!last) {
      issues.push({
        code: 'unsupported-test',
        severity: 'fail',
        message: 'Özet doğrulama (test/lint/derleme) iddia ediyor ama bu koşuda geçen bir test sonucu yok. Başarılı kabuk çağrısı test kanıtı değildir.',
      });
    } else if (last.evidence !== 'pass') {
      const counts = `${Number(last.passed) || 0} geçti · ${Number(last.failed) || 0} başarısız · ${Number(last.skipped) || 0} atlandı`;
      const detail = `${counts}; ${last.reason || 'gerekçe yok'}`;
      if (last.evidence === 'fail') {
        issues.push({
          code: 'test-failed',
          severity: 'fail',
          message: `Özet testlerin geçtiğini iddia ediyor ama son test sonucu başarısız (${detail}).`,
        });
      } else {
        issues.push({
          code: 'test-unverified',
          severity: 'fail',
          message: `Özet testlerin geçtiğini iddia ediyor ama son test sonucu doğrulanmadı (${detail}). Sıfır test, atlanan test, ayrıştırılamayan çıktı ya da zaman aşımı başarı sayılmaz.`,
        });
      }
    }
  }

  // 3) Dosya değişti, özet adlarını anmıyor → sessiz değişiklik.
  if (ev.writes.length > 0) {
    const named = ev.writes.filter((w) => mentionsPath(summary, w.path));
    if (!named.length) {
      const list = ev.writes.map((w) => w.path || w.name).filter(Boolean).slice(0, 4).join(', ');
      issues.push({
        code: 'silent-change',
        severity: 'warn',
        message: `Bu koşuda ${ev.writes.length} dosya değişti ama özet hiçbirini adlandırmıyor (${list}).`,
      });
    }
  }

  // 4) "Boş yama": yazan araç çağrısı var ama hedefi okunamadı → izlenemez.
  const noPath = ev.writes.filter((w) => !w.path);
  if (noPath.length) {
    issues.push({
      code: 'unattributed-write',
      severity: 'info',
      message: `${noPath.length} yazma çağrısının hedef dosyası okunamadı; değişiklik izlenemiyor.`,
    });
  }

  const worst = issues.reduce((n, i) => Math.max(n, SEVERITY_RANK[i.severity] || 0), 0);
  const verdict = worst >= 2 ? 'fail' : worst === 1 ? 'warn' : 'ok';

  return {
    verdict,
    issues,
    counts: { writes: ev.writes.length, shells: ev.shells.length, reads: ev.reads, calls: ev.calls, tests: ev.tests.length },
    claims,
  };
}

// footer — `finish` özetinin SONUNA eklenecek kısa blok. Denetim temizse ''
// döner (temiz koşuya gürültü eklenmez).
function footer(result) {
  const r = result && typeof result === 'object' ? result : null;
  if (!r || !Array.isArray(r.issues) || !r.issues.length) return '';
  const mark = { fail: '✗', warn: '!', info: '·' };
  const lines = r.issues.map((i) => `${mark[i.severity] || '·'} ${i.message}`);
  return '\n\n---\nKoşu denetimi (kanıt):\n' + lines.join('\n');
}

// verdictLabel — UI/kayıt için Türkçe etiket.
const VERDICT_LABELS = {
  ok: 'kanıtlı',
  warn: 'uyarı',
  fail: 'kanıtsız iddia',
};

function verdictLabel(verdict) {
  return VERDICT_LABELS[String(verdict || '')] || VERDICT_LABELS.ok;
}

module.exports = {
  CHANGE_CLAIM_RES,
  TEST_CLAIM_RES,
  NEGATION_RE,
  VERDICT_LABELS,
  detectClaims,
  collectEvidence,
  extractPath,
  mentionsPath,
  audit,
  footer,
  verdictLabel,
};
