// reMona — KANITI SÜRÜME BAĞLA (C02, SAF, BAĞIMSIZ).
//
// Amaç: plan §05 "Kanıt" sözleşmesini ve plan §11 C02 kabulünü TEK yerde
// uygulamak:
//
//   "Kaynak, bağımlılık, test tanımı veya ortam değişince ilgili kanıt eski
//    olarak işaretlenir. Geçerli kanıt yeniden açılabilir."
//
// KAYIT
//   { evidenceId, criterionId, sourceHash, patchHash, environmentHash,
//     testHash, result, artifactRef?, recordedAt? }
//
//   · `evidenceId` kaydın İÇERİĞİNDEN türetilir (`ev1-…`): kayıt elle
//     düzenlenirse kimlik tutmaz (`evidence_tampered`). Kriptografik imza
//     DEĞİLDİR; kimliği yeniden hesaplayan bilinçli sahtecilik C08'in imza
//     zincirine aittir (bkz. docs/KANIT-SURUMLEME.md).
//   · Kapsam alanları `sourceHash, patchHash, environmentHash, testHash`
//     boş olabilir: boş alan "bu boyut bağlanmadı" demektir ve karşılaştırmada
//     güncel özet verilmişse ESKİ sayılır (fail-closed).
//   · `criterionVersion`, `testsRun`, `parseable`, `skipped`, `approvedBy`
//     isteğe bağlı bağlam alanlarıdır: C01 ölçüt eşleştirmesi bunları okur,
//     C02 sürüm kararını bunlara dayandırmaz.
//
// SÖZLEŞME
//   1. SAF: saat, rastgelelik, dosya, ağ, npm paketi YOKTUR. Aynı girdi aynı
//      özeti ve aynı kaydı üretir. `recordedAt` çağırandan gelir.
//   2. KAPSAM ÖZETİ KARARLIDIR:
//        · dosya sırası önemsizdir (yol sırasına göre dizilir),
//        · satır sonu CRLF/LF farkı önemsizdir (LF'ye çevrilir),
//        · dosya sonundaki boşluk/satır sonu önemsizdir (`\s+$` kırpılır),
//        · iç boşluk ve içerik BİREBİR önemlidir,
//        · yol ayırıcısı `/`ye çevrilir, baştaki `./` atılır,
//        · aynı yol iki kez verilirse REDDEDİLİR (`duplicate_path`).
//      Yama metni (diff) sıra duyarlıdır: yalnız CRLF/LF ve dosya sonu
//      normalize edilir. Ortam nesnesi anahtar sırasından bağımsızdır;
//      metin değerleri kırpılır.
//   3. ESKİLİK KARARI: `compare(record, current)` boyut boyut karşılaştırır ve
//        valid · stale-source · stale-patch · stale-environment · stale-test ·
//        stale-multiple
//      durumlarından birini, ayrıca DEĞİŞEN BOYUT LİSTESİNİ (`reasons`)
//      döndürür. `current` içinde verilmeyen boyut denetlenmez (bilinmeyen
//      değil, "bu raporda bakılmadı").
//   4. YENİDEN AÇMA: `reopen(records, evidenceId, current, {artifacts})`
//      geçerli kanıtı defterdeki/kayıttaki `artifactRef` üzerinden döndürür;
//      model çağırmaz (`modelCalled:false`). Eski kanıt yeniden açılmaz:
//      durum ve gerekçe döner, eser (artifact) verilmez.
//   5. TATMİN KAPISI BURADA DEĞİLDİR: "eski kanıt ölçütü tatmin etmez" kuralı
//      `providers/criteria.js` raporundadır; bu modül yalnız durum üretir.
//      A08 (`shared/task-state.js`) kabul kapısının tek yetkilisi kalır.
//
// İki yükleyici, tek dosya (criteria.js kalıbı): ana süreçte `require`,
// tarayıcıda `<script>`. Dosya sistemi ve ağ kullanılmaz.
(function (root) {
  'use strict';

  const SCHEMA = 1;
  const DIMENSIONS = Object.freeze(['source', 'patch', 'environment', 'test']);
  const HASH_KEYS = Object.freeze(['sourceHash', 'patchHash', 'environmentHash', 'testHash']);
  const DIM_KEY = Object.freeze({
    source: 'sourceHash',
    patch: 'patchHash',
    environment: 'environmentHash',
    test: 'testHash',
  });
  const PREFIX = Object.freeze({
    source: 'src1-',
    patch: 'patch1-',
    environment: 'env1-',
    test: 'test1-',
  });
  const RESULT_VALUES = Object.freeze(['passed', 'failed', 'error', 'unknown']);
  const STATUSES = Object.freeze({
    VALID: 'valid',
    STALE_PREFIX: 'stale-',
    STALE_SOURCE: 'stale-source',
    STALE_PATCH: 'stale-patch',
    STALE_ENVIRONMENT: 'stale-environment',
    STALE_TEST: 'stale-test',
    STALE_MULTIPLE: 'stale-multiple',
    STALE_TAMPERED: 'stale-tampered',
    MISSING: 'missing',
  });

  const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:@#-]{0,119}$/;
  const HASH_MAX = 200;
  const REF_MAX = 300;
  const AT_MAX = 80;
  const TEXT_MAX = 120;

  function err(error, field, extra) {
    return Object.assign({ ok: false, error, field: field || '' }, extra || {});
  }

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function controlFree(s) {
    return !/[\u0000-\u001f]/.test(s);
  }

  // hash64 — bağımlılıksız, KARARLI 64 bit özet (criteria.js ile aynı
  // karışım). Kriptografik DEĞİLDİR; sürüm değişimini görünür kılar.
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

  // normText — CRLF/LF farkı ve dosya sonu boşluğu önemsiz; iç boşluk AYNEN
  // kalır (biçimlendirme değişikliği kanıtı eskitir).
  function normText(v) {
    return String(v == null ? '' : v).replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  }

  // normPath — ayırıcı tekleştirme. `..` çözülmez: yol kimliği çağıranın
  // verdiği göreli yoldur.
  function normPath(v) {
    let p = String(v == null ? '' : v).trim().replace(/\\/g, '/');
    while (p.startsWith('./')) p = p.slice(2);
    return p;
  }

  // canon — nesne anahtarlarını sıralayan derin biçim; özet anahtar sırasına
  // bağlı olmasın.
  function canon(v) {
    if (v == null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(canon);
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = canon(v[k]);
    return out;
  }

  function normDigest(value, field) {
    const d = String(value == null ? '' : value).trim();
    if (!d) return { ok: true, hash: '' };
    if (d.length > HASH_MAX || !controlFree(d)) return err('bad_digest', field);
    return { ok: true, hash: d };
  }

  // parseEntries — üç girdi biçimi: açık liste, yol→içerik nesnesi, önceden
  // hesaplanmış özet (`{digest}` ya da düz metin). Düz metin özet sayılır:
  // kaynak listesi metin olarak anlamsızdır.
  function parseEntries(input, field) {
    if (input == null) return { ok: true, entries: [] };
    if (typeof input === 'string') {
      const d = normDigest(input, field);
      return d.ok ? { ok: true, digest: d.hash } : d;
    }
    if (typeof input !== 'object') return err('bad_files', field);
    if (!Array.isArray(input) && typeof input.digest === 'string') {
      const d = normDigest(input.digest, field);
      return d.ok ? { ok: true, digest: d.hash } : d;
    }
    let raw;
    if (Array.isArray(input)) {
      raw = input.map((e) => {
        if (Array.isArray(e) && e.length >= 2) return { path: e[0], content: e[1] };
        if (e && typeof e === 'object') {
          const path = e.path != null ? e.path : e.file;
          let content = e.content;
          if (content === undefined && e.text !== undefined) content = e.text;
          return { path, content: content === undefined ? '' : content };
        }
        return null;
      });
    } else {
      raw = Object.keys(input)
        .filter((k) => k !== 'digest')
        .map((k) => ({ path: k, content: input[k] }));
    }
    const seen = new Set();
    const entries = [];
    for (const e of raw) {
      if (!e || typeof e !== 'object') return err('bad_files', field);
      const p = normPath(e.path);
      if (!p) return err('bad_path', field);
      if (seen.has(p)) return err('duplicate_path', field, { path: p });
      seen.add(p);
      entries.push({ path: p, content: e.content });
    }
    return { ok: true, entries };
  }

  function byPath(a, b) {
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  }

  function filesHash(input, prefix, field) {
    const parsed = parseEntries(input, field);
    if (!parsed.ok) return parsed;
    if (parsed.digest !== undefined) return { ok: true, hash: parsed.digest, paths: [], digest: true };
    const entries = parsed.entries.slice().sort(byPath);
    const body = entries.map((e) => e.path + '\u0001' + normText(e.content)).join('\u0002');
    return {
      ok: true,
      hash: prefix + hash64(body),
      paths: entries.map((e) => e.path),
      digest: false,
    };
  }

  // hashSource — kaynak kapsamı: dosya listesi ya da çağıranın özeti.
  function hashSource(input) {
    return filesHash(input, PREFIX.source, 'source');
  }

  // hashTest — test TANIMI kapsamı (test dosyaları/metinleri).
  function hashTest(input) {
    return filesHash(input, PREFIX.test, 'tests');
  }

  // hashPatch — yama/çalışma ağacı: diff metni (sıra duyarlı) ya da dosya
  // anlık görüntüsü listesi.
  function hashPatch(input) {
    if (typeof input === 'string') {
      return { ok: true, hash: PREFIX.patch + hash64(normText(input)), paths: [], digest: false };
    }
    return filesHash(input, PREFIX.patch, 'patch');
  }

  function normEnvironment(input) {
    const out = {};
    if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
    for (const k of Object.keys(input).sort()) {
      const v = input[k];
      if (v === undefined || v === null) continue;
      if (typeof v === 'string') out[k] = v.trim();
      else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
      else if (typeof v === 'object') out[k] = canon(v);
      else out[k] = String(v);
    }
    return out;
  }

  // hashEnvironment — çağıranın verebildiği ortam alanları (node, platform,
  // model, bağımlılık özeti…). Anahtar sırası önemsiz, değerler kırpılır.
  function hashEnvironment(input) {
    if (input == null) return { ok: true, hash: '', environment: {}, digest: false };
    if (typeof input === 'string') {
      const d = normDigest(input, 'environment');
      return d.ok ? { ok: true, hash: d.hash, environment: {}, digest: true } : d;
    }
    if (typeof input !== 'object' || Array.isArray(input)) return err('bad_environment', 'environment');
    if (typeof input.digest === 'string') {
      const d = normDigest(input.digest, 'environment');
      return d.ok ? { ok: true, hash: d.hash, environment: {}, digest: true } : d;
    }
    const env = normEnvironment(input);
    return {
      ok: true,
      hash: PREFIX.environment + hash64(JSON.stringify(canon(env))),
      environment: env,
      digest: false,
    };
  }

  // hashScope — dört boyutu TEK çağrıda hesaplar. Girdi:
  //   { source, patch, tests, environment } (sources/patches/test/env kısa
  //   adları da kabul edilir). Verilmeyen ortam '' (denetimsiz); verilmeyen
  //   kaynak/yama/test BOŞ LİSTE özetidir (deterministik).
  function hashScope(scope) {
    const s = scope && typeof scope === 'object' && !Array.isArray(scope) ? scope : {};
    const src = hashSource(hasOwn(s, 'source') ? s.source : s.sources);
    if (!src.ok) return src;
    const pat = hashPatch(hasOwn(s, 'patch') ? s.patch : s.patches);
    if (!pat.ok) return pat;
    const tst = hashTest(hasOwn(s, 'tests') ? s.tests : s.test);
    if (!tst.ok) return tst;
    const env = hashEnvironment(hasOwn(s, 'environment') ? s.environment : s.env);
    if (!env.ok) return env;
    return {
      ok: true,
      hashes: {
        sourceHash: src.hash,
        patchHash: pat.hash,
        environmentHash: env.hash,
        testHash: tst.hash,
      },
      // Çağıranın ÖNCEDEN hesapladığı özet (dosya listesi değil): okuma
      // yüzeyi bu boyutu çalışma alanından yeniden hesaplayamaz, atlar.
      digests: {
        source: src.digest === true,
        patch: pat.digest === true,
        environment: env.digest === true,
        test: tst.digest === true,
      },
      paths: {
        sourcePaths: src.paths,
        patchPaths: pat.paths,
        testPaths: tst.paths,
      },
      environment: env.environment || {},
    };
  }

  // ── kayıt ────────────────────────────────────────────────────────────────

  function optText(value, field, max) {
    if (value === undefined || value === null) return { ok: true, value: '' };
    const s = String(value);
    if (s.length > max || !controlFree(s)) return err('bad_field', field);
    return { ok: true, value: s };
  }

  // evidenceBody — KİMLİĞİN tek kaynağı. Alanlar sabit: boş alanlar da girer
  // (kayıt düzenlenince kimlik değişir).
  function evidenceBody(r) {
    const body = {
      criterionId: r.criterionId,
      criterionVersion: r.criterionVersion || 0,
      result: r.result,
      artifactRef: r.artifactRef || '',
      recordedAt: r.recordedAt === undefined ? 0 : r.recordedAt,
      testsRun: r.testsRun || 0,
      parseable: r.parseable === true,
      skipped: r.skipped === true,
      approvedBy: r.approvedBy || '',
    };
    for (const k of HASH_KEYS) body[k] = r[k] || '';
    return body;
  }

  // makeRecord — ham kanıttan kanonik kaydı üretir; `evidenceId` içerikten
  // türetilir. Doğrulama hatası `{ok:false, error, field}` döner.
  function makeRecord(raw) {
    const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const criterionId = String(r.criterionId == null ? '' : r.criterionId).trim();
    if (!SAFE_ID.test(criterionId)) return err('bad_criterion_id', 'criterionId');
    const result = String(r.result == null ? '' : r.result);
    if (RESULT_VALUES.indexOf(result) < 0) return err('bad_result', 'result');
    const hashes = {};
    for (const k of HASH_KEYS) {
      const v = String(r[k] == null ? '' : r[k]).trim();
      if (v.length > HASH_MAX || !controlFree(v)) return err('bad_hash', k);
      hashes[k] = v;
    }
    let criterionVersion = 0;
    if (r.criterionVersion !== undefined && r.criterionVersion !== null) {
      criterionVersion = Number(r.criterionVersion);
      if (!Number.isInteger(criterionVersion) || criterionVersion < 1) {
        return err('bad_criterion_version', 'criterionVersion');
      }
    }
    const ref = optText(r.artifactRef, 'artifactRef', REF_MAX);
    if (!ref.ok) return ref;
    let recordedAt = 0;
    if (r.recordedAt !== undefined && r.recordedAt !== null) {
      if (typeof r.recordedAt === 'number' && Number.isFinite(r.recordedAt)) recordedAt = r.recordedAt;
      else if (typeof r.recordedAt === 'string' && r.recordedAt.trim()) recordedAt = r.recordedAt.trim().slice(0, AT_MAX);
      else return err('bad_recorded_at', 'recordedAt');
    }
    let testsRun = 0;
    if (r.testsRun !== undefined && r.testsRun !== null) {
      testsRun = Number(r.testsRun);
      if (!Number.isInteger(testsRun) || testsRun < 0) return err('bad_tests_run', 'testsRun');
    }
    const by = optText(r.approvedBy, 'approvedBy', TEXT_MAX);
    if (!by.ok) return by;
    const record = Object.assign({}, hashes, {
      evidenceId: '',
      criterionId,
      result,
      artifactRef: ref.value,
      recordedAt,
      criterionVersion,
      testsRun,
      parseable: r.parseable === true,
      skipped: r.skipped === true,
      approvedBy: by.value,
    });
    record.evidenceId = 'ev1-' + hash64(JSON.stringify(canon(evidenceBody(record))));
    return { ok: true, record };
  }

  // validate — kaydı normalleştirir ve TAHRİBATI saptar: `evidenceId` yeniden
  // hesaplananla eşleşmiyorsa kayıt REDDEDİLİR (`evidence_tampered`).
  function validate(record) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      return err('bad_evidence', 'evidence');
    }
    const made = makeRecord(record);
    if (!made.ok) return made;
    const given = String(record.evidenceId == null ? '' : record.evidenceId).trim();
    if (!given) return err('missing_evidence_id', 'evidenceId');
    if (given !== made.record.evidenceId) {
      return err('evidence_tampered', 'evidenceId', {
        expected: made.record.evidenceId,
        actual: given,
      });
    }
    return { ok: true, record: made.record };
  }

  // ── eskime karşılaştırması ───────────────────────────────────────────────

  // compare — eski kayıt ile GÜNCEL kapsam özetlerini karşılaştırır. Güncel
  // değer verilmeyen boyut denetlenmez; verilen boyutta fark varsa nedeni
  // listeye girer. Boş bağlanmış alan + dolu güncel özet = `…_unbound`
  // (bağlanmamış kanıt güncel kapsama uyduğunu İDDİA EDEMEZ).
  function compare(record, current, opts) {
    const v = validate(record);
    if (!v.ok) return v;
    const cur = current && typeof current === 'object' && !Array.isArray(current) ? current : {};
    const reasons = [];
    const detail = [];
    for (const dim of DIMENSIONS) {
      const key = DIM_KEY[dim];
      const raw = cur[key];
      if (raw === undefined || raw === null || raw === '') continue;
      if (typeof raw !== 'string') return err('bad_current', key);
      const have = raw.trim();
      if (!have) continue;
      if (have.length > HASH_MAX || !controlFree(have)) return err('bad_current', key);
      const bound = v.record[key] || '';
      if (bound === have) continue;
      reasons.push(dim);
      detail.push({
        dimension: dim,
        code: bound ? dim + '_changed' : dim + '_unbound',
        bound,
        current: have,
      });
    }
    let status = STATUSES.VALID;
    if (reasons.length === 1) status = STATUSES.STALE_PREFIX + reasons[0];
    else if (reasons.length > 1) status = STATUSES.STALE_MULTIPLE;
    return {
      ok: true,
      status,
      valid: status === STATUSES.VALID,
      reasons,
      detail,
      evidenceId: v.record.evidenceId,
      criterionId: v.record.criterionId,
    };
  }

  // statuses — kanıt listesindeki SON kayıt ölçüt başına kazanır; her ölçüt
  // için bir durum döner. Bozuk/oynanmış kayıt `stale-tampered` olur ve ASLA
  // geçerli sayılmaz.
  function statuses(records, current) {
    const list = Array.isArray(records) ? records : [];
    const byId = new Map();
    for (const raw of list) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const cid = String(raw.criterionId == null ? '' : raw.criterionId).trim();
      if (!SAFE_ID.test(cid)) continue;
      const v = validate(raw);
      if (!v.ok) {
        byId.set(cid, {
          criterionId: cid,
          evidenceId: String(raw.evidenceId == null ? '' : raw.evidenceId),
          status: STATUSES.STALE_TAMPERED,
          reasons: ['tampered'],
          detail: [],
          evidence: null,
          error: v.error,
        });
        continue;
      }
      const cmp = compare(v.record, current);
      if (!cmp.ok) {
        byId.set(cid, {
          criterionId: cid,
          evidenceId: v.record.evidenceId,
          status: STATUSES.STALE_TAMPERED,
          reasons: ['tampered'],
          detail: [],
          evidence: null,
          error: cmp.error,
        });
        continue;
      }
      byId.set(cid, {
        criterionId: cid,
        evidenceId: v.record.evidenceId,
        status: cmp.status,
        reasons: cmp.reasons,
        detail: cmp.detail,
        evidence: v.record,
        error: '',
      });
    }
    return Array.from(byId.values()).sort((a, b) => (a.criterionId < b.criterionId ? -1 : a.criterionId > b.criterionId ? 1 : 0));
  }

  // describeStatus — rapor sözlüğü: `valid | stale:<boyut[+boyut]> | missing`.
  function describeStatus(input) {
    const status = typeof input === 'string' ? input : String(input && input.status ? input.status : '');
    const reasons = input && Array.isArray(input.reasons) ? input.reasons : [];
    if (status === STATUSES.VALID) return STATUSES.VALID;
    if (status === STATUSES.MISSING) return STATUSES.MISSING;
    if (status.indexOf('stale') === 0) {
      const dims = status === STATUSES.STALE_MULTIPLE
        ? (reasons.length ? reasons : DIMENSIONS.slice())
        : [status.slice('stale-'.length)];
      return 'stale:' + dims.join('+');
    }
    return 'stale:unknown';
  }

  // ── yeniden açma ─────────────────────────────────────────────────────────

  function artifactOf(opts, ref) {
    if (!ref) return null;
    const src = opts && opts.artifacts;
    if (typeof src === 'function') {
      try {
        const got = src(ref);
        return got == null ? null : got;
      } catch { return null; }
    }
    if (src && typeof src === 'object' && hasOwn(src, ref)) return src[ref];
    return null;
  }

  // reopen — GEÇERLİ kanıtı yeniden açar: kaydı yeniden doğrular, güncel
  // kapsamla karşılaştırır ve `artifactRef`in işaret ettiği eseri döndürür.
  // Model ÇAĞIRMAZ; `modelCalled:false` sözleşmedir. Eski kanıt açılmaz:
  // durum + gerekçe döner, eser verilmez.
  function reopen(records, evidenceId, current, opts) {
    const want = String(evidenceId == null ? '' : evidenceId);
    if (!want) return err('evidence_not_found', 'evidenceId');
    const list = Array.isArray(records) ? records : [];
    let found = null;
    for (const r of list) {
      if (r && typeof r === 'object' && String(r.evidenceId || '') === want) found = r;
    }
    if (!found) return err('evidence_not_found', 'evidenceId');
    const v = validate(found);
    if (!v.ok) {
      return {
        ok: true,
        valid: false,
        status: STATUSES.STALE_TAMPERED,
        reasons: ['tampered'],
        evidenceId: want,
        evidence: null,
        artifactRef: '',
        artifact: null,
        modelCalled: false,
        error: v.error,
      };
    }
    const cmp = compare(v.record, current);
    if (!cmp.ok) return cmp;
    if (cmp.status !== STATUSES.VALID) {
      return {
        ok: true,
        valid: false,
        status: cmp.status,
        reasons: cmp.reasons,
        detail: cmp.detail,
        evidenceId: want,
        evidence: v.record,
        artifactRef: '',
        artifact: null,
        modelCalled: false,
      };
    }
    const ref = v.record.artifactRef;
    const artifact = artifactOf(opts, ref);
    return {
      ok: true,
      valid: true,
      status: STATUSES.VALID,
      reasons: [],
      detail: [],
      evidenceId: want,
      evidence: v.record,
      artifactRef: ref,
      artifact,
      artifactMissing: !!ref && artifact == null,
      modelCalled: false,
    };
  }

  // reopenAll — geçerli kayıtların tamamını yeniden açar (rapor yüzeyi için).
  function reopenAll(records, current, opts) {
    const list = Array.isArray(records) ? records : [];
    const out = [];
    for (const s of statuses(list, current)) {
      if (s.status !== STATUSES.VALID) continue;
      out.push(reopen(list, s.evidenceId, current, opts));
    }
    return out;
  }

  // fromTestResult — B02 test sonucundan kanıt kaydı: `pass` → passed,
  // `fail` → failed, `unverified` → unknown. Sıfır test/atlanan/ayrıştırılamayan
  // sonuç C01 katmanında ayrıca reddedilir; burada yalnız taşınır.
  function fromTestResult(testResult, base) {
    const tr = testResult && typeof testResult === 'object' ? testResult : {};
    const b = base && typeof base === 'object' ? base : {};
    const result = tr.evidence === 'pass' ? 'passed'
      : tr.evidence === 'fail' ? 'failed' : 'unknown';
    const skipped = Number(tr.skipped) > 0;
    const merged = Object.assign({}, b, {
      result,
      testsRun: tr.testsRun,
      parseable: tr.parseable === true,
      skipped,
    });
    return makeRecord(merged);
  }

  const api = {
    SCHEMA,
    DIMENSIONS,
    HASH_KEYS,
    DIM_KEY,
    PREFIX,
    RESULT_VALUES,
    STATUSES,
    hash64,
    normText,
    normPath,
    canon,
    hashSource,
    hashPatch,
    hashTest,
    hashEnvironment,
    hashScope,
    normEnvironment,
    makeRecord,
    validate,
    compare,
    statuses,
    describeStatus,
    reopen,
    reopenAll,
    fromTestResult,
  };

  if (root) root.RemonaEvidence = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);
