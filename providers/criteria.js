// reMona — KABUL ÖLÇÜTLERİ (SAF, BAĞIMSIZ).
//
// Amaç: kabul ölçütlerini göreve/koşuya BAĞLAMAK. Bugüne kadar ölçütler yalnız
// serbest metin ya da A03 korpusunun `task.json` dosyasındaydı; koşu defteri
// hangi zorunlu maddenin hangi sürümle beklendiğini taşımıyordu. Bu modül
// plan §05 "Ölçüt" sözleşmesini TEK yerde tanımlar:
//
//   { criterionId, required, kind, testRef, reviewer, version, text? }
//
// SÖZLEŞME
//   1. SAF: Date.now / Math.random / require / fs / ağ YOKTUR. Aynı girdi aynı
//      kaydı ve aynı `criteriaVersion` özetini üretir.
//   2. KARARLI KİMLİK: `criterionId` bir kez kullanılır; silinen kimlik
//      `retiredIds` içinde kalır ve YENİDEN KULLANILAMAZ.
//   3. SÜRÜM: bir maddenin İÇERİĞİ değişince `version` bir artar. Yalnız sıra
//      değişirse sürüm ATMAZ (sıra içerik değildir).
//   4. KÜME SÜRÜMÜ: `criteriaVersion`, ZORUNLU maddelerin kanonik özetidir
//      (`cv1-…`). Aynı zorunlu küme aynı özeti verir; içerik/sürüm değişince
//      özet DEĞİŞİR. İsteğe bağlı madde değişikliği zorunlu özeti değiştirmez.
//   5. ONAY: onay kaydı `{criteriaVersion, approvedBy, approvedAt}` taşır.
//      Küme özeti değiştiyse ESKİ ONAY GEÇERSİZDİR (`criteria_changed`).
//      İçerik A→B→A geri dönse bile sürüm arttığı için eski onay geri gelmez.
//   6. KANIT: bir kanıt ancak `evidence.criterionVersion` maddenin GÜNCEL
//      `version` değerine eşitse tatmin edebilir. Eski sürüm kanıtı ASLA
//      "satisfied" olamaz.
//
// A08 (`shared/task-state.js`) kabul kapısının TEK yetkilisidir; bu modül
// onun kurallarını yeniden yazmaz. `criterionAddedEvents` yalnız A08'in
// mevcut `criterion_added` olaylarını üretir; `report` ise okuma/raporlama
// projeksiyonudur (kabul kararı A08 `accepted` olayıdır).
//
// İki yükleyici, tek dosya (run-events.js kalıbı): ana süreçte `require`,
// renderer'da `<script>`. Dosya sistemi ve ağ kullanılmaz.
(function (root) {
  'use strict';

  const SCHEMA = 1;

  // Doğrulama türleri. A03 korpusu dördünü kullanır; C01 "insan onayı"nı
  // ayrı tür yapar (plan §05: "İnsan onayı, otomatik kontrol ve gözlem ayrı
  // türlerdir").
  const KINDS = Object.freeze([
    'hidden-test',
    'forbidden-path',
    'answer-match',
    'needs-live-run',
    'human',
  ]);

  // Kanıt durumu. `missing-evidence` = hiç kayıt yok; `unverified` = kayıt var
  // ama bu sürüm/tür için kanıt sayılmaz; `unsatisfied` = kanıtlı başarısızlık.
  const STATUSES = Object.freeze({
    SATISFIED: 'satisfied',
    UNSATISFIED: 'unsatisfied',
    UNVERIFIED: 'unverified',
    MISSING: 'missing-evidence',
  });

  // Kimlikler nesne anahtarı olarak da kullanılır: `__proto__` gibi anahtarlar
  // durumu bozmasın diye A08 ile AYNI dar desen (tek kaynak kuralı).
  const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:@#-]{0,119}$/;
  const MAX_CRITERIA = 200;
  const TEXT_MAX = 400;

  // `testRef` biçimi türe göre daralır. Gizli test ve yasak yol bir KİMLİK/
  // GLOB'dur (boşluk taşımaz); yanıt anahtarı, canlı koşum ve insan onayı
  // serbest metin olabilir ama denetim karakteri taşıyamaz.
  const TEST_REF_PATTERNS = {
    'hidden-test': /^[A-Za-z0-9_.\/@#:+-]{1,300}$/,
    'forbidden-path': /^[A-Za-z0-9_.*?[\]{}!@#:$+^~\/-]{1,300}$/,
    'answer-match': /^[^\u0000-\u001f]{1,300}$/,
    'needs-live-run': /^[^\u0000-\u001f]{1,300}$/,
    human: /^[^\u0000-\u001f]{1,300}$/,
  };

  function err(error, field, extra) {
    return Object.assign({ ok: false, error, field: field || '' }, extra || {});
  }

  function textOf(v, max) {
    const s = v == null ? '' : String(v);
    return s.length > max ? s.slice(0, max) : s;
  }

  function isFiniteNumber(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  // hash64 — bağımlılıksız, KARARLI 64 bit özet (iki bağımsız 32 bit karışım).
  // Kriptografik DEĞİLDİR; amaç sürüm değişimini görünür kılmaktır (C02 imza
  // zinciri geldiğinde kriptografik özet oraya taşınır).
  function hash64(s) {
    let h1 = 2166136261;
    let h2 = 5381;
    for (let i = 0; i < s.length; i += 1) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
      h2 = (Math.imul(h2, 33) ^ c) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
  }

  // ── madde normalizasyonu ───────────────────────────────────────────────────

  function testRefOk(kind, ref) {
    const re = TEST_REF_PATTERNS[kind];
    return !!re && re.test(ref);
  }

  // normalizeCriterion — tek madde. `version` verilirse korunur (defterden
  // geri yükleme); verilmezse 1'dir. `required` maddede sorumlu ZORUNLUDUR:
  // plan kabulü "her zorunlu madde için ... sorumlu vardır" der.
  function normalizeCriterion(raw, index) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return err('invalid_criterion', '', { index });
    const criterionId = String(raw.criterionId != null ? raw.criterionId : (raw.id != null ? raw.id : '')).trim();
    if (!SAFE_ID.test(criterionId)) return err('bad_criterion_id', 'criterionId', { index });
    if (typeof raw.required !== 'boolean') return err('bad_required', 'required', { index });
    const kind = String(raw.kind == null ? '' : raw.kind).trim();
    if (KINDS.indexOf(kind) < 0) return err('unknown_kind', 'kind', { index });
    if (typeof raw.testRef !== 'string') return err('bad_test_ref', 'testRef', { index });
    const testRef = raw.testRef.trim();
    if (!testRefOk(kind, testRef)) return err('bad_test_ref', 'testRef', { index });
    const reviewer = raw.reviewer == null ? '' : String(raw.reviewer).trim();
    if (reviewer.length > 120) return err('bad_reviewer', 'reviewer', { index });
    if (raw.required === true && !reviewer) return err('bad_reviewer', 'reviewer', { index });
    let version = 1;
    if (raw.version !== undefined && raw.version !== null) {
      version = Number(raw.version);
      if (!Number.isInteger(version) || version < 1) return err('bad_version', 'version', { index });
    }
    if (raw.text != null && typeof raw.text !== 'string') return err('bad_text', 'text', { index });
    return {
      ok: true,
      criterion: {
        criterionId,
        required: raw.required,
        kind,
        testRef,
        reviewer,
        version,
        text: textOf(raw.text, TEXT_MAX),
      },
    };
  }

  // contentKey — sürüm DIŞI içerik. Sıra ve sürüm içerik sayılmaz.
  function contentKey(c) {
    return [c.required ? '1' : '0', c.kind, c.testRef, c.reviewer, c.text].join('\u0001');
  }

  function byId(a, b) {
    return a.criterionId < b.criterionId ? -1 : a.criterionId > b.criterionId ? 1 : 0;
  }

  // requiredCanon — ZORUNLU kümenin kanonik metni. Maddeler kimliğe göre
  // sıralanır: aynı küme farklı sırada aynı özeti verir.
  function requiredCanon(criteria) {
    return criteria
      .filter((c) => c.required === true)
      .map((c) => [c.criterionId, c.kind, c.testRef, c.reviewer, String(c.version), c.text].join('\u0001'))
      .sort()
      .join('\u0002');
  }

  function digestOf(criteria) {
    return 'cv1-' + hash64(requiredCanon(criteria));
  }

  function normalizeRetired(raw) {
    if (raw == null) return { ok: true, ids: [] };
    if (!Array.isArray(raw)) return err('bad_retired_ids', 'retiredIds');
    const seen = new Set();
    const ids = [];
    for (const v of raw) {
      const id = String(v == null ? '' : v).trim();
      if (!SAFE_ID.test(id)) return err('bad_retired_id', 'retiredIds');
      if (seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    ids.sort();
    return { ok: true, ids };
  }

  // defineSet — listeyi normalleştirir ve kararlı küme sürümünü üretir.
  // Boş liste GEÇERLİDİR: "zorunlu ölçüt yok" raporlanır (`criteria_missing`);
  // bu, kabul üretmez.
  function defineSet(list, opts) {
    const o = opts || {};
    if (!Array.isArray(list)) return err('bad_criteria_list', 'criteria');
    if (list.length > MAX_CRITERIA) return err('too_many_criteria', 'criteria', { limit: MAX_CRITERIA });
    const retiredRes = normalizeRetired(o.retiredIds);
    if (!retiredRes.ok) return retiredRes;
    const retired = new Set(retiredRes.ids);
    const seen = new Set();
    const criteria = [];
    for (let i = 0; i < list.length; i += 1) {
      const n = normalizeCriterion(list[i], i);
      if (!n.ok) return n;
      const c = n.criterion;
      if (seen.has(c.criterionId)) {
        return err('duplicate_criterion', 'criterionId', { index: i, criterionId: c.criterionId });
      }
      if (retired.has(c.criterionId)) {
        return err('criterion_reused', 'criterionId', { index: i, criterionId: c.criterionId });
      }
      seen.add(c.criterionId);
      criteria.push(c);
    }
    criteria.sort(byId);
    return {
      ok: true,
      set: {
        criteria,
        retiredIds: retiredRes.ids,
        criteriaVersion: digestOf(criteria),
        requiredCount: criteria.filter((c) => c.required === true).length,
        totalCount: criteria.length,
      },
    };
  }

  // asSet — küme ya da çıplak liste kabul et (okuma yolu defterdeki listeyi
  // taşır; çağıran ikinci kez sarmalamak zorunda kalmasın).
  function asSet(input, opts) {
    if (input && typeof input === 'object' && !Array.isArray(input)
      && Array.isArray(input.criteria) && typeof input.criteriaVersion === 'string') {
      return { ok: true, set: input };
    }
    if (Array.isArray(input)) return defineSet(input, opts);
    return err('bad_set', 'set');
  }

  // changeSet — önceki kümeye göre ekle/çıkar/değiştir. Değişen madde sürüm
  // ATAR; sıra değişikliği değişiklik DEĞİLDİR. Silinen kimlik emekliye ayrılır
  // ve aynı değişiklikte yeniden eklenemez.
  function changeSet(prev, nextList, opts) {
    const p = asSet(prev, opts);
    if (!p.ok) return p;
    if (!Array.isArray(nextList)) return err('bad_criteria_list', 'criteria');
    if (nextList.length > MAX_CRITERIA) return err('too_many_criteria', 'criteria', { limit: MAX_CRITERIA });
    const previous = p.set;
    const byPrev = new Map(previous.criteria.map((c) => [c.criterionId, c]));
    const retired = new Set(Array.isArray(previous.retiredIds) ? previous.retiredIds : []);
    const seen = new Set();
    const changes = [];
    const next = [];
    for (let i = 0; i < nextList.length; i += 1) {
      const n = normalizeCriterion(nextList[i], i);
      if (!n.ok) return n;
      const raw = n.criterion;
      if (seen.has(raw.criterionId)) {
        return err('duplicate_criterion', 'criterionId', { index: i, criterionId: raw.criterionId });
      }
      if (retired.has(raw.criterionId)) {
        return err('criterion_reused', 'criterionId', { index: i, criterionId: raw.criterionId });
      }
      seen.add(raw.criterionId);
      const old = byPrev.get(raw.criterionId);
      if (!old) {
        next.push(Object.assign({}, raw, { version: 1 }));
        changes.push({ criterionId: raw.criterionId, change: 'added', fromVersion: 0, toVersion: 1 });
      } else if (contentKey(old) === contentKey(raw)) {
        // İçerik aynı: sürüm KORUNUR (sıra değişikliği sürüm attırmaz).
        next.push(Object.assign({}, old));
      } else {
        const version = old.version + 1;
        next.push(Object.assign({}, raw, { version }));
        changes.push({ criterionId: raw.criterionId, change: 'changed', fromVersion: old.version, toVersion: version });
      }
    }
    for (const old of previous.criteria) {
      if (seen.has(old.criterionId)) continue;
      retired.add(old.criterionId);
      changes.push({ criterionId: old.criterionId, change: 'removed', fromVersion: old.version, toVersion: 0 });
    }
    next.sort(byId);
    changes.sort((a, b) => (a.criterionId < b.criterionId ? -1 : a.criterionId > b.criterionId ? 1 : 0));
    const set = {
      criteria: next,
      retiredIds: Array.from(retired).sort(),
      criteriaVersion: digestOf(next),
      requiredCount: next.filter((c) => c.required === true).length,
      totalCount: next.length,
    };
    return {
      ok: true,
      set,
      changes,
      previousCriteriaVersion: previous.criteriaVersion,
      criteriaVersion: set.criteriaVersion,
      digestChanged: previous.criteriaVersion !== set.criteriaVersion,
    };
  }

  // ── onay ───────────────────────────────────────────────────────────────────

  function normalizeApproval(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return err('bad_approval', 'approval');
    const criteriaVersion = String(raw.criteriaVersion == null ? '' : raw.criteriaVersion).trim();
    if (!criteriaVersion) return err('bad_approval', 'criteriaVersion');
    const approvedBy = String(raw.approvedBy == null ? '' : raw.approvedBy).trim();
    if (!approvedBy) return err('bad_approval', 'approvedBy');
    if (approvedBy.length > 120) return err('bad_approval', 'approvedBy');
    const approvedAt = raw.approvedAt;
    const atOk = isFiniteNumber(approvedAt)
      || (typeof approvedAt === 'string' && approvedAt.trim().length > 0);
    if (!atOk) return err('bad_approval', 'approvedAt');
    return {
      ok: true,
      approval: {
        criteriaVersion,
        approvedBy,
        approvedAt: typeof approvedAt === 'string' ? approvedAt.trim() : approvedAt,
      },
    };
  }

  // approvalFor — kümenin GÜNCEL özetine bağlı onay kaydı üretir.
  // İmza uyumu: approvalFor(set, 'kalite', 1700000000000) ya da
  // approvalFor(set, { approvedBy, approvedAt }).
  function approvalFor(setInput, approvedBy, approvedAt) {
    const s = asSet(setInput);
    if (!s.ok) return s;
    let by = approvedBy;
    let at = approvedAt;
    if (approvedBy && typeof approvedBy === 'object' && !Array.isArray(approvedBy)) {
      by = approvedBy.approvedBy;
      at = approvedBy.approvedAt;
    }
    return normalizeApproval({ criteriaVersion: s.set.criteriaVersion, approvedBy: by, approvedAt: at });
  }

  // checkApproval — ÇEKİRDEK KURAL: onay yalnız AYNI criteriaVersion'a bağlıysa
  // geçerlidir. Küme özeti değiştiyse (madde değişti/eklendi/çıktı) eski onay
  // GEÇERSİZDİR; gerekçe `criteria_changed` olur.
  function checkApproval(setInput, approval) {
    const s = asSet(setInput);
    if (!s.ok) return s;
    const current = s.set.criteriaVersion;
    if (approval == null) {
      return {
        ok: true,
        state: 'none',
        valid: false,
        reason: 'approval_missing',
        criteriaVersion: current,
        approvalCriteriaVersion: '',
        approvedBy: '',
      };
    }
    const n = normalizeApproval(approval);
    if (!n.ok) {
      return {
        ok: true,
        state: 'invalid',
        valid: false,
        reason: 'bad_approval',
        criteriaVersion: current,
        approvalCriteriaVersion: '',
        approvedBy: '',
      };
    }
    if (n.approval.criteriaVersion !== current) {
      return {
        ok: true,
        state: 'invalid',
        valid: false,
        reason: 'criteria_changed',
        criteriaVersion: current,
        approvalCriteriaVersion: n.approval.criteriaVersion,
        approvedBy: n.approval.approvedBy,
      };
    }
    return {
      ok: true,
      state: 'valid',
      valid: true,
      reason: 'ok',
      criteriaVersion: current,
      approvalCriteriaVersion: n.approval.criteriaVersion,
      approvedBy: n.approval.approvedBy,
    };
  }

  // ── kanıt eşleştirme / rapor ───────────────────────────────────────────────

  function collectEvidence(input) {
    const out = {};
    if (Array.isArray(input)) {
      for (const e of input) {
        if (!e || typeof e !== 'object' || Array.isArray(e)) continue;
        const id = String(e.criterionId == null ? '' : e.criterionId).trim();
        if (id) out[id] = e; // son kayıt kazanır (A08 ile aynı görünüm)
      }
      return out;
    }
    if (input && typeof input === 'object') {
      for (const k of Object.keys(input)) {
        const v = input[k];
        if (v == null) continue;
        out[k] = Array.isArray(v) ? v[v.length - 1] : v;
      }
    }
    return out;
  }

  // ── C02 · kanıt sürüm durumu ────────────────────────────────────────────
  // `providers/evidence.js` eskiliği üretir; bu modül onu TÜKETİR ve tatmin
  // kararına çevirir. Durum sözlüğü: `valid`, `missing`, `stale-<boyut>` ya
  // da `stale:<boyut[+boyut]>`. Tanınmayan değer FAIL-CLOSED: eski sayılır.
  function normalizeEvidenceStatus(input) {
    if (input == null) return null;
    let status = '';
    let reasons = [];
    if (typeof input === 'string') {
      status = input.trim();
    } else if (typeof input === 'object' && !Array.isArray(input)) {
      status = String(input.status == null ? '' : input.status).trim();
      if (Array.isArray(input.reasons)) reasons = input.reasons.map(String).filter(Boolean);
    } else {
      return { state: 'stale', reasons: ['unknown'] };
    }
    if (!status) return { state: 'stale', reasons: ['unknown'] };
    if (status === 'valid') return { state: 'valid', reasons: [] };
    if (status === 'missing') return { state: 'missing', reasons: [] };
    if (status.indexOf('stale') === 0) {
      const tail = status.replace(/^stale[-:]/, '');
      if (status === 'stale-multiple' || !tail) {
        if (!reasons.length) reasons = ['multiple'];
      } else if (!reasons.length) {
        reasons = tail.split('+').filter(Boolean);
      }
      return { state: 'stale', reasons: reasons.length ? reasons : ['unknown'] };
    }
    return { state: 'stale', reasons: ['unknown'] };
  }

  function evidenceStatusText(es, hasEvidence) {
    if (!hasEvidence) return 'missing';
    // C01 geriye dönük çağrısı: kapsam durumu verilmediyse yalnız ölçüt
    // sürümü/biçimi doğrulanmıştır (C02 kapısı CLI/ajan yolunda uygulanır).
    if (!es) return 'valid';
    if (es.state === 'valid') return 'valid';
    if (es.state === 'missing') return 'missing';
    return 'stale:' + (es.reasons.length ? es.reasons.join('+') : 'unknown');
  }

  // evaluate — tek madde + tek kanıt kaydı. SIRA ÖNEMLİ:
  //   1) hiç kanıt yok → missing-evidence
  //   2) kanıt başka maddeye ait → unverified
  //   3) result 'failed' → unsatisfied (kanıtlı başarısızlık)
  //   4) result 'passed' değil → unverified
  //   5) sürüm tutmuyor → unverified (ESKİ KANIT ASLA TATMİN ETMEZ)
  //   5b) C02: kapsam durumu geçerli değilse → unverified (`stale-evidence`);
  //      ESKİ KANIT ASLA TATMİN ETMEZ
//   6) atlanan/sıfır test/ayrıştırılamayan → unverified (A08 ile aynı çekirdek)
//   7) insan onayı: approvedBy zorunlu (A08 bu türü henüz ayrı bilmez; insan
//      onayı C01 raporu + onay kaydıyla görünür — sınır belgede yazılı)
  function evaluate(c, evidence, statusInput) {
    const es = normalizeEvidenceStatus(statusInput);
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
      return { status: STATUSES.MISSING, reason: 'no-evidence', evidence: null, evidenceStatus: 'missing', staleReasons: [] };
    }
    const result = String(evidence.result == null ? '' : evidence.result);
    const criterionVersion = Number(evidence.criterionVersion);
    const testsRun = Number(evidence.testsRun);
    const meta = {
      result: result || 'unknown',
      criterionVersion: Number.isInteger(criterionVersion) ? criterionVersion : null,
      testsRun: Number.isInteger(testsRun) ? testsRun : null,
      evidenceStatus: evidenceStatusText(es, true),
      staleReasons: es && es.state === 'stale' ? es.reasons : [],
    };
    if (evidence.criterionId != null && String(evidence.criterionId) !== c.criterionId) {
      return { status: STATUSES.UNVERIFIED, reason: 'evidence-mismatch', evidence: meta };
    }
    if (result === 'failed') return { status: STATUSES.UNSATISFIED, reason: 'test-failed', evidence: meta };
    if (result !== 'passed') return { status: STATUSES.UNVERIFIED, reason: 'bad-result', evidence: meta };
    if (!Number.isInteger(criterionVersion) || criterionVersion < 1) {
      return { status: STATUSES.UNVERIFIED, reason: 'bad-criterion-version', evidence: meta };
    }
    if (criterionVersion !== c.version) {
      return { status: STATUSES.UNVERIFIED, reason: 'stale-criterion-version', evidence: meta };
    }
    // C02 — kapsam/sürüm eskimesi. Kanıt biçimsel olarak geçerli olsa bile
    // kaynak/yama/ortam/test tanımı değiştiyse tatmin ÜRETEMEZ.
    if (es && es.state !== 'valid') {
      return {
        status: STATUSES.UNVERIFIED,
        reason: 'stale-evidence',
        evidence: meta,
        evidenceStatus: evidenceStatusText(es, true),
        staleReasons: es.reasons || [],
      };
    }
    if (evidence.skipped === true) {
      return { status: STATUSES.UNVERIFIED, reason: 'skipped', evidence: meta };
    }
    if (c.kind === 'human') {
      const approvedBy = String(evidence.approvedBy == null ? '' : evidence.approvedBy).trim();
      if (!approvedBy) return { status: STATUSES.UNVERIFIED, reason: 'approver-required', evidence: meta };
      return { status: STATUSES.SATISFIED, reason: 'ok', evidence: meta };
    }
    // A08 `criterionSatisfied` ile AYNI çekirdek: sıfır test ve ayrıştırılamayan
    // sonuç kanıt değildir (insan onayı yukarıda ayrı ele alınır).
    if (!(Number.isInteger(testsRun) && testsRun > 0)) {
      return { status: STATUSES.UNVERIFIED, reason: 'zero-tests', evidence: meta };
    }
    if (evidence.parseable !== true) {
      return { status: STATUSES.UNVERIFIED, reason: 'unparseable', evidence: meta };
    }
    return { status: STATUSES.SATISFIED, reason: 'ok', evidence: meta };
  }

  // report — okuma/raporlama projeksiyonu. `status`:
  //   criteria_missing  → zorunlu madde YOK (asla accepted değil)
  //   approval_invalid  → onay kaydı küme sürümüne bağlı değil
  //   criteria_unmet    → en az bir zorunlu madde tatmin edilmedi
  //   accepted          → tüm zorunlu maddeler tatmin edildi
  // Kabul kararı yine A08 `accepted` olayınındır; bu yalnız okuma görünümüdür.
  //
  // `opts.evidenceStatus`: C02 köprüsü — ölçüt kimliği → `valid | missing |
  // stale-…` (string) ya da `{status, reasons}`. Verilmezse C01 davranışı
  // korunur (yalnız sürüm/biçim denetimi); verilirse eski kanıt `stale-evidence`
  // ile unverified olur ve ASLA tatmin etmez. Eskilik kararı burada
  // HESAPLANMAZ: `providers/evidence.js` üretir, bu modül tüketir.
  function report(setInput, evidenceByCriterion, opts) {
    const s = asSet(setInput);
    if (!s.ok) return s;
    const o = opts || {};
    const statusMap = o.evidenceStatus && typeof o.evidenceStatus === 'object' && !Array.isArray(o.evidenceStatus)
      ? o.evidenceStatus : null;
    const evidence = collectEvidence(evidenceByCriterion);
    const items = [];
    let required = 0;
    let optional = 0;
    let satisfied = 0;
    let unsatisfied = 0;
    let unverified = 0;
    let missing = 0;
    let stale = 0;
    for (const c of s.set.criteria) {
      const es = statusMap ? statusMap[c.criterionId] : null;
      const e = evaluate(c, evidence[c.criterionId], es);
      const esNorm = normalizeEvidenceStatus(es);
      const esText = evidenceStatusText(esNorm, !!evidence[c.criterionId]);
      items.push(Object.assign({}, c, {
        status: e.status,
        reason: e.reason,
        evidence: e.evidence,
        evidenceStatus: esText,
        staleReasons: esNorm && esNorm.state === 'stale' ? esNorm.reasons : [],
      }));
      if (c.required === true) required += 1;
      else optional += 1;
      if (e.status === STATUSES.SATISFIED) satisfied += 1;
      else if (e.status === STATUSES.UNSATISFIED) unsatisfied += 1;
      else if (e.status === STATUSES.UNVERIFIED) unverified += 1;
      else missing += 1;
      if (esText.indexOf('stale:') === 0) stale += 1;
    }
    const requiredMissing = items
      .filter((it) => it.required === true && it.status !== STATUSES.SATISFIED)
      .map((it) => it.criterionId);
    const approval = checkApproval(s.set, o.approval);
    let status;
    if (required === 0) status = 'criteria_missing';
    else if (approval.state === 'invalid') status = 'approval_invalid';
    else if (requiredMissing.length) status = 'criteria_unmet';
    else status = 'accepted';
    return {
      ok: true,
      criteriaVersion: s.set.criteriaVersion,
      total: items.length,
      required,
      optional,
      satisfied,
      unsatisfied,
      unverified,
      missing,
      stale,
      requiredMissing,
      items,
      approval: {
        state: approval.state,
        valid: approval.valid === true,
        reason: approval.reason,
        approvedBy: approval.approvedBy || '',
        criteriaVersion: approval.approvalCriteriaVersion || '',
      },
      status,
      criteriaMissing: required === 0,
    };
  }

  // ── A08 köprüsü ────────────────────────────────────────────────────────────

  function safeIdOr(v, fallback) {
    const s = String(v == null ? '' : v).trim();
    return SAFE_ID.test(s) ? s : fallback;
  }

  // criterionAddedEvents — A08'in MEVCUT `criterion_added` olaylarını üretir.
  // A08 kuralları burada TEKRARLANMAZ: olay zarfı ve payload alanları
  // `shared/task-state.js` sözleşmesiyle aynıdır. `seq` çağıranın akışına göre
  // `startSeq`ten başlar; `attempt` payload'a taşınır.
  function criterionAddedEvents(setInput, opts) {
    const s = asSet(setInput);
    if (!s.ok) return s;
    const o = opts || {};
    const runId = safeIdOr(o.runId, 'criteria');
    const nAttempt = Number(o.attempt);
    const attempt = Number.isInteger(nAttempt) && nAttempt >= 1 ? nAttempt : 1;
    const nStart = Number(o.startSeq);
    const startSeq = Number.isInteger(nStart) && nStart >= 1 ? nStart : 1;
    const clockOk = isFiniteNumber(o.occurredAt)
      || (typeof o.occurredAt === 'string' && o.occurredAt.trim().length > 0);
    const occurredAt = clockOk ? o.occurredAt : 0;
    const runTag = hash64(runId).slice(0, 8);
    const events = s.set.criteria.map((c, i) => ({
      eventId: 'cr-' + runTag + '-a' + attempt + '-e' + (i + 1) + '-v' + c.version,
      runId,
      seq: startSeq + i,
      kind: 'criterion_added',
      occurredAt,
      schemaVersion: SCHEMA,
      // `attempt` A08 `applyAll` sıralaması için AÇIKÇA taşınır (task-state
      // sözleşmesi: yeniden oynatmada payload.attempt yoksa olay deneme 0
      // sayılır ve sıra bozulur).
      payload: {
        attempt,
        criterionId: c.criterionId,
        required: c.required,
        kind: c.kind,
        testRef: c.testRef,
        reviewer: c.reviewer,
        version: c.version,
        text: c.text,
      },
    }));
    return { ok: true, events };
  }

  // taskEventsFromLedger — koşu defterindeki `criterion_added` satırlarını
  // A08 olay zarfına çevirir. `seq` `opts.startSeq`ten (varsayılan 1) başlar:
  // defter geçici tipler yüzünden boşluk taşır, A08 ise boşluksuz ister.
  // `eventId` defter satırından korunur (tekrar ayıklama aynı kimlikle çalışır).
  // Deneme alanı satırdan/payload'dan taşınır; çağıran olayları A08'in AKTİF
  // denemesine eklemelidir.
  function taskEventsFromLedger(events, opts) {
    const list = Array.isArray(events) ? events.slice() : [];
    const o = opts || {};
    const nStart = Number(o.startSeq);
    const startSeq = Number.isInteger(nStart) && nStart >= 1 ? nStart : 1;
    const rows = list.filter((e) => e && (e.type === 'criterion_added' || e.kind === 'criterion_added'));
    rows.sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0));
    return rows.map((row, i) => {
      const p = row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload) ? row.payload : {};
      const nAttempt = Number(p.attempt != null ? p.attempt : row.attempt);
      const attempt = Number.isInteger(nAttempt) && nAttempt >= 1 ? nAttempt : 1;
      const runId = safeIdOr(row.runId, 'criteria');
      const clock = row.at != null ? row.at : (row.occurredAt != null ? row.occurredAt : 0);
      return {
        eventId: safeIdOr(row.eventId, 'cr-ledger-' + (i + 1)),
        runId,
        seq: startSeq + i,
        kind: 'criterion_added',
        occurredAt: clock,
        schemaVersion: SCHEMA,
        payload: Object.assign({}, p, { attempt }),
      };
    });
  }

  const api = {
    SCHEMA,
    KINDS,
    STATUSES,
    MAX_CRITERIA,
    TEST_REF_PATTERNS,
    defineSet,
    changeSet,
    approvalFor,
    normalizeApproval,
    checkApproval,
    report,
    criterionAddedEvents,
    taskEventsFromLedger,
    // Denetimler için dışa açık saf yardımcılar.
    normalizeCriterion,
    contentKey,
    digestOf,
    hash64,
  };

  if (root) root.RemonaCriteria = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);
