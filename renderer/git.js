// reMona — "Git" yan paneli: çalışma alanının deposunu GÖR ve (kullanıcı
// isterse) yönet: değişenleri sahnele, commit et, dal yönet, uzakla eşitle,
// farkı ve commit geçmişini oku.
//
// NEDEN AYRI YÜZEY: git bilgisi şimdiye kadar yalnız ajan isteminin içindeki
// `gitStatus` fotoğrafıydı — kullanıcı ne değiştiğini görmek için terminale
// gitmek zorundaydı. Panel aynı okumayı (providers/git.js) görünür kılar;
// yazma eylemleri de aynı beyaz listeden geçer (kabuk yok, dal adı doğrulanır).
//
// DEĞİŞMEZ KURALLAR
//  1. BU MODÜL KOMUT ÜRETMEZ: git çağrısının tamamı ana süreçtedir
//     (providers/git.js + main.js IPC). Burada yalnız veri çizilir.
//  2. YIKICI EYLEM İKİ ADIMDIR: "geri al" ve "dalı sil" ilk tıklamada silah
//     sesi çıkarır (düğme "emin misin?"e döner, 4 sn sonra kendini kurar),
//     ikinci tıklama uygular. İzlenmeyen dosyalar geri alınamaz — orada düğme
//     hiç çizilmez.
//  3. HASSAS DOSYANIN İÇERİĞİ OKUNMAZ (main.js kapısı): satır `sensitive`
//     işaretiyle gelir, tıklama yerine gerekçe basılır; ağaç farkında ve
//     commit yamasında hassas bölümler gövdeden AYIKLANIR.
//  4. Panel PENCERE durumu tutmaz (kapsam başına ayrı görünüm yok): içerik
//     tamamen çalışma alanından türer, sohbet değişince tazelenir.
//  5. AĞ EYLEMLERİ PAROLA SORMAZ (GIT_TERMINAL_PROMPT=0): uzak kimlik
//     istiyorsa çağrı asılı kalmaz, sınıflandırılmış bir hata döner ve
//     kullanıcıya çare yazılır.
'use strict';

(() => {
  let A = null;                 // app.js API'si (init ile gelir)
  let status = null;            // son okunan durum (main'den)
  let branches = [];            // dal listesi
  let commits = [];             // son commit'ler
  let remotes = [];             // uzak depolar ({name, fetch, push})
  let remoteDefault = '';       // varsayılan uzak adı ('origin' ya da ilk)
  let stats = null;             // { worktree:{files,add,del}, staged:{...} }
  let error = null;             // { error, message } — okuma düştüyse
  let diff = null;              // { path, staged, untracked, text, truncated }
  let commitView = null;        // { sha, meta, text, truncated } — commit yaması
  let armed = '';               // iki adımlı "geri al" için silahlanmış yol
  let armedTimer = null;
  let branchMenuOpen = false;   // ⋯ dal işlemleri menüsü
  let branchRename = false;     // "yeniden adlandır" satırı açık mı
  let newBranchOpen = false;    // "Yeni dal" satırı açık mı
  let remoteAddOpen = false;    // "uzak ekle" satırı açık mı
  let branchArm = '';           // iki adımlı "dalı sil" için silahlanmış dal
  let branchTimer = null;
  let ignoreWhitespace = false; // -w: boşluk farklarını gizle
  let busy = false;             // yazma sürerken düğmeler kilitli

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
  // Simge SATIR İÇİ çizilir: bu panel çizimden sonra `RemonaIcons.mount()`
  // çağırmaz, data-icon işaretleri boş kalırdı (sidedock.js ile aynı yol).
  const icon = (name, size) => (window.ICON ? ICON(name, size) : '');

  // ── çalışma alanı ────────────────────────────────────────────────────────

  function workspace() {
    try {
      const chat = A && A.activeChat ? A.activeChat() : null;
      return (A && A.resolveWorkspace ? A.resolveWorkspace(chat) : '')
        || (A && A.state && A.state.config && A.state.config.workspace) || '';
    } catch { return ''; }
  }

  function api() {
    const r = window.remona;
    return r && typeof r.gitStatus === 'function' ? r : null;
  }

  // call — köprü varlığını sınar: eski bir pakette yöntem yoksa panel patlamaz,
  // "desteklenmiyor" diyen dürüst bir sonuç döner.
  function call(name, ...args) {
    const r = api();
    if (!r || typeof r[name] !== 'function') return Promise.resolve({ ok: false, error: 'unsupported', message: 'Bu sürümde desteklenmiyor' });
    return r[name](...args);
  }

  function toast(msg, kind) {
    if (A && typeof A.toast === 'function') A.toast(msg, kind);
  }

  // ── veri ────────────────────────────────────────────────────────────────

  // refresh — durum + dallar + commit'ler + uzaklar + satır istatistiği.
  // Hepsi PARALEL okunur ve aynı çalışma alanına aittir; biri düşerse panel
  // yine çizilir (tek eksik bölüm sessizce sadeleşir).
  async function refresh() {
    const r = api();
    const ws = workspace();
    if (!r || !ws) {
      status = null; branches = []; commits = []; remotes = []; stats = null; error = null;
      render();
      return;
    }
    busy = true;
    try {
      const [st, br, lg, rm, sx] = await Promise.all([
        r.gitStatus(ws),
        typeof r.gitBranches === 'function' ? r.gitBranches(ws) : Promise.resolve({ branches: [] }),
        typeof r.gitLog === 'function' ? r.gitLog(ws, 12) : Promise.resolve({ commits: [] }),
        typeof r.gitRemoteInfo === 'function' ? r.gitRemoteInfo(ws) : Promise.resolve({ remotes: [] }),
        typeof r.gitStats === 'function' ? r.gitStats(ws) : Promise.resolve(null),
      ]);
      busy = false;
      error = st && st.ok === false && st.error !== 'notrepo' ? { error: st.error, message: st.message } : null;
      status = st || null;
      branches = (br && Array.isArray(br.branches)) ? br.branches : [];
      commits = (lg && Array.isArray(lg.commits)) ? lg.commits : [];
      remotes = (rm && Array.isArray(rm.remotes)) ? rm.remotes : [];
      remoteDefault = (rm && rm.default) || '';
      stats = sx && sx.ok !== false ? sx : null;
    } catch (e) {
      busy = false;
      error = { error: 'fail', message: String((e && e.message) || e) };
      status = null;
    }
    // Seçili fark/commit hâlâ geçerli mi? Dosya listeden düştüyse kapat.
    if (diff && !(status && status.files || []).some((f) => f.path === diff.path)) diff = null;
    if (commitView && !commits.some((c) => c.sha === commitView.sha)) commitView = null;
    render();
    if (window.RemonaSideDock) window.RemonaSideDock.refresh();
  }

  // showDiff — seçili dosyanın farkını oku. İzlenmeyen dosyada git diff boş
  // döner; ana süreç içeriği '+' satırlarına çevirip gönderir.
  async function showDiff(path, staged, untracked) {
    const r = api();
    const ws = workspace();
    if (!r || !ws || !path) return;
    commitView = null;
    const f = (status && status.files || []).find((x) => x.path === path);
    if (f && f.sensitive) {
      diff = { path, staged: !!staged, text: '', sensitive: true, message: 'Hassas dosya içeriği arayüze taşınmaz (.env, anahtar, kimlik deposu).' };
      render();
      return;
    }
    try {
      const d = await r.gitDiff(ws, { path, staged: !!staged, untracked: !!untracked, ignoreWhitespace });
      diff = d && d.ok
        ? { path, staged: !!staged, untracked: !!untracked, text: String(d.text || ''), truncated: d.truncated === true }
        : { path, staged: !!staged, untracked: !!untracked, text: '', message: (d && d.message) || 'Fark okunamadı' };
    } catch (e) {
      diff = { path, staged: !!staged, untracked: !!untracked, text: '', message: String((e && e.message) || e) };
    }
    render();
  }

  // showCommit — bir commit'in başlığı + yaması (main süreç hassas bölümleri
  // ayıklar). Aynı anda tek görünüm açıktır: fark kapanır.
  async function showCommit(sha) {
    const ws = workspace();
    if (!ws || !sha) return;
    if (commitView && commitView.sha === sha) { commitView = null; render(); return; }
    diff = null;
    const d = await call('gitShow', ws, sha);
    commitView = d && d.ok
      ? { sha, text: String(d.text || ''), truncated: d.truncated === true, empty: d.empty === true, sensitiveHidden: d.sensitiveHidden || 0, meta: d.meta || {} }
      : { sha, text: '', message: (d && d.message) || 'Commit okunamadı' };
    render();
  }

  // ── çizim ───────────────────────────────────────────────────────────────

  // codeOf — satır başındaki tek harfli rozet: izlenmeyen 'U', sahnede ne
  // varsa o harf, yoksa çalışma ağacının harfi.
  function codeOf(f) {
    if (f.untracked) return 'U';
    if (f.index && f.index !== ' ') return f.index;
    if (f.worktree && f.worktree !== ' ') return f.worktree;
    return '·';
  }

  // statFor — satırın +N −M rozeti. Sahne bölümünde sahne istatistiği, çalışma
  // bölümünde çalışma ağacı istatistiği okunur; ikili dosyada sayı yerine
  // "ikili" yazılır (yanıltıcı "0 + 0 −" çizilmez).
  function statFor(path, staged) {
    if (!stats) return null;
    const bucket = staged ? stats.staged : stats.worktree;
    if (!bucket || !Array.isArray(bucket.files)) return null;
    const hit = bucket.files.find((x) => x.path === path);
    return hit || null;
  }

  function statHTML(s) {
    if (!s) return '';
    if (s.binary) return '<span class="gt-stat"><span class="gt-bin">ikili</span></span>';
    const parts = [];
    if (s.add) parts.push(`<span class="gt-add">+${s.add}</span>`);
    if (s.del) parts.push(`<span class="gt-del">−${s.del}</span>`);
    if (!parts.length) return '';
    return `<span class="gt-stat">${parts.join('')}</span>`;
  }

  function syncRow() {
    const hasRemote = remotes.length > 0;
    const name = remoteDefault || (remotes[0] ? remotes[0].name : '');
    const track = status.upstream
      ? (status.ahead ? `↑${status.ahead}` : '') + (status.behind ? ` ↓${status.behind}` : '')
      : '';
    const bits = [];
    if (hasRemote) {
      const pullOk = !!status.upstream && !status.detached;
      const pushOk = !status.detached && !status.unborn;
      bits.push(`<button class="btn-ghost gt-mini" data-gt="fetch" type="button" title="Uzaktaki değişiklikleri indir (çalışma ağacına dokunmaz)">Yenile</button>`);
      bits.push(`<button class="btn-ghost gt-mini${status.behind ? ' gt-mine' : ''}" data-gt="pull" type="button"${pullOk ? '' : ' disabled'} title="${pullOk ? 'Uzaktakini hızlı-ileri al (--ff-only)' : 'Dalın uzak izi yok — önce Gönder'}">Çek${status.behind ? ' ↓' + status.behind : ''}</button>`);
      bits.push(`<button class="btn-ghost gt-mini" data-gt="push" type="button"${pushOk ? '' : ' disabled'} title="${pushOk ? (status.upstream ? 'Commit\'leri uzağa gönder' : 'Dalı uzağa bağla ve gönder (-u)') : (status.unborn ? 'Henüz commit yok' : 'Ayrık HEAD gönderilemez')}">Gönder${status.ahead ? ' ↑' + status.ahead : ''}</button>`);
      bits.push('<span class="grow"></span>');
      bits.push(`<span class="gt-sync-note">${esc(name)}${track ? ' · ' + track : ''}</span>`);
    } else {
      bits.push(`<span class="gt-sync-note">Uzak depo tanımlı değil</span>`);
      bits.push('<span class="grow"></span>');
      bits.push(`<button class="btn-ghost gt-mini" data-gt="remoteAddOpen" type="button">Uzak ekle…</button>`);
    }
    const row = `<div class="gt-sync">${bits.join('')}</div>`;
    if (!remoteAddOpen) return row;
    return row + `<div class="gt-new">
        <input id="gtRemoteUrl" class="gt-new-input" placeholder="uzak adres (https://… ya da git@…)" spellcheck="false" autocomplete="off" />
        <button id="gtRemoteGo" class="btn-ghost gt-mini" type="button">Ekle</button>
        <button id="gtRemoteCancel" class="btn-ghost gt-mini" type="button">Vazgeç</button>
      </div>`;
  }

  function branchBar() {
    const box = $('gtBranch');
    if (!box) return;
    if (!status || !status.repo) {
      box.innerHTML = status && status.repo === false && status.ok === true
        ? '<span class="gt-notrepo">Bu klasör git deposu değil</span>'
        : (error ? `<span class="gt-err">${esc(error.message || 'git okunamadı')}</span>`
          : '<span class="gt-muted">Çalışma alanı seçilmedi</span>');
      return;
    }
    const cur = status.branch || '—';
    const track = status.upstream
      ? `<span class="gt-track" title="Uzak iz: ${esc(status.upstream)}">${status.ahead ? '↑' + status.ahead : ''}${status.behind ? '↓' + status.behind : ''}${!status.ahead && !status.behind ? 'güncel' : ''}</span>`
      : '';
    const flags = [status.detached ? 'ayrık HEAD' : '', status.unborn ? 'henüz commit yok' : ''].filter(Boolean);
    const opts = branches.map((b) => `<option value="${esc(b.name)}"${b.current ? ' selected' : ''}>${esc(b.name)}${b.current ? ' (burada)' : ''}</option>`).join('');
    const canRename = !status.detached && !status.unborn;
    const canDelete = branches.length > 1 && !status.detached;
    const menuOpen = branchMenuOpen;
    const menu = menuOpen ? `<div class="gt-bmenu" role="menu">
        <button type="button" data-gt="branchRenameOpen"${canRename ? '' : ' disabled'}>Yeniden adlandır…</button>
        ${branchArm === cur
          ? `<button type="button" class="danger" data-gt="branchDelete" data-branch="${esc(cur)}">Emin misin?</button>
             <button type="button" class="danger" data-gt="branchDeleteForce" data-branch="${esc(cur)}">Yine de sil (zorla)</button>`
          : `<button type="button" class="danger" data-gt="branchArm" data-branch="${esc(cur)}"${canDelete ? '' : ' disabled'} title="${canDelete ? 'Üzerinde bulunduğunuz dal silinemez' : 'Son dal silinemez'}">Dalı sil</button>`}
      </div>` : '';
    box.innerHTML = `
      <div class="gt-cur">
        <span class="gt-cur-name" title="${esc(status.root || '')}">${esc(cur)}</span>
        ${track}
        ${flags.map((f) => `<span class="gt-flag">${esc(f)}</span>`).join('')}
        <span class="grow"></span>
        <select id="gtBranchSel" class="gt-branch-sel" title="Dal değiştir"${branches.length ? '' : ' disabled'}>
          ${opts || '<option>dal yok</option>'}
        </select>
        <div class="gt-bmenu-wrap">
          <button id="gtBranchMenu" class="icon-btn" type="button" title="Dal işlemleri" aria-haspopup="true" aria-expanded="${menuOpen ? 'true' : 'false'}">${icon('more', 13)}</button>
          ${menu}
        </div>
        <button id="gtNewBranch" class="btn-ghost gt-mini" type="button" title="Yeni dal oluştur">Yeni dal</button>
      </div>
      ${branchRename ? `<div class="gt-new">
        <input id="gtRenameName" class="gt-new-input" value="${esc(status.detached ? '' : cur)}" placeholder="yeni dal adı" spellcheck="false" autocomplete="off" />
        <button id="gtRenameGo" class="btn-ghost gt-mini" type="button">Adlandır</button>
        <button id="gtRenameCancel" class="btn-ghost gt-mini" type="button">Vazgeç</button>
      </div>` : ''}
      ${newBranchOpen ? `<div class="gt-new">
        <input id="gtNewName" class="gt-new-input" placeholder="yeni dal adı (örn. feat/git-panel)" spellcheck="false" autocomplete="off" />
        <button id="gtNewGo" class="btn-ghost gt-mini" type="button">Oluştur</button>
        <button id="gtNewCancel" class="btn-ghost gt-mini" type="button">Vazgeç</button>
      </div>` : ''}
      ${syncRow()}`;
  }

  function rowHTML(f, group) {
    const sensitive = f.sensitive === true;
    const code = codeOf(f);
    const name = f.path.split('/').pop() || f.path;
    const dir = f.path.slice(0, f.path.length - name.length);
    const isArmed = armed === f.path;
    const stat = statHTML(statFor(f.path, group === 'staged'));
    const buttons = [];
    if (group === 'staged') {
      buttons.push(`<button class="btn-ghost gt-mini" data-gt="unstage" data-path="${esc(f.path)}" type="button" title="Sahneden çıkar">çıkar</button>`);
    } else {
      buttons.push(`<button class="btn-ghost gt-mini" data-gt="stage" data-path="${esc(f.path)}" type="button" title="Sahneye al">sahnele</button>`);
      if (!f.untracked) {
        buttons.push(isArmed
          ? `<button class="btn-ghost gt-mini danger" data-gt="discard" data-path="${esc(f.path)}" type="button" title="Değişiklikler kalıcı olarak kaybolur">emin misin?</button>`
          : `<button class="btn-ghost gt-mini" data-gt="arm" data-path="${esc(f.path)}" type="button" title="Dosyayı son commit hâline döndür">geri al</button>`);
      }
    }
    return `<div class="gt-row${sensitive ? ' sens' : ''}${isArmed ? ' armed' : ''}">
        <button class="gt-file" data-gt="diff" data-path="${esc(f.path)}" data-staged="${group === 'staged' ? '1' : '0'}" data-untracked="${f.untracked ? '1' : '0'}" type="button" title="${esc(f.path)}">
          <span class="gt-code c-${esc(code)}">${esc(code)}</span>
          <span class="gt-path">${dir ? `<span class="gt-dir">${esc(dir)}</span>` : ''}${esc(name)}</span>
          <span class="gt-what">${esc(f.label || '')}</span>
        </button>
        ${stat}
        <span class="gt-row-btns">${buttons.join('')}</span>
      </div>`;
  }

  function sectionHTML(title, files, group, bulk) {
    if (!files.length) return '';
    const bulkBtn = bulk
      ? `<button class="btn-ghost gt-mini" data-gt="${bulk}" type="button">${bulk === 'stageAll' ? 'tümünü sahnele' : 'tümünü çıkar'}</button>`
      : '';
    return `<div class="gt-sec">
        <div class="gt-sec-head"><span>${esc(title)}</span><span class="gt-count">${files.length}</span><span class="grow"></span>${bulkBtn}</div>
        ${files.map((f) => rowHTML(f, group)).join('')}
      </div>`;
  }

  // patchLines — fark/yama gövdesini renkli satırlara çevirir. Başlık satırları
  // (diff --git / index / --- / +++) ayrı sınıfa düşer ki kod satırlarıyla
  // karışmasın.
  function patchLines(text) {
    return String(text || '').split('\n').map((l) => {
      let cls = '';
      if (l.startsWith('@@')) cls = 'hunk';
      else if (/^(diff --git|index |--- |\+\+\+ |new file|deleted file|rename |similarity )/.test(l)) cls = 'meta';
      else if (l.startsWith('+')) cls = 'add';
      else if (l.startsWith('-')) cls = 'del';
      return `<span class="gt-l${cls ? ' ' + cls : ''}">${esc(l)}</span>`;
    }).join('\n');
  }

  // diffHTML — dosya farkı: satır türüne göre renklenir.
  function diffHTML() {
    if (!diff) return '';
    const wsBtn = `<button id="gtDiffWsToggle" class="btn-ghost gt-mini${ignoreWhitespace ? ' active' : ''}" type="button" title="Boşluk farklarını yoksay (-w)">${ignoreWhitespace ? 'Boşluk gizli' : 'Boşluk göster'}</button>`;
    const head = `<div class="gt-diff-head">
        <span>${esc(diff.path)}${diff.staged ? ' · sahne' : ''}</span>
        <span class="grow"></span>
        ${wsBtn}
        <button id="gtDiffClose" class="icon-btn" title="Farkı kapat">${icon('x', 13)}</button>
      </div>`;
    if (diff.sensitive || diff.message) {
      const msg = diff.sensitive
        ? 'Hassas dosya içeriği arayüze taşınmaz (.env, anahtar, kimlik deposu).'
        : String(diff.message || 'Fark yok');
      return `<div class="gt-diff">${head}<div class="gt-diff-note">${esc(msg)}</div></div>`;
    }
    if (!String(diff.text || '').trim()) {
      return `<div class="gt-diff">${head}<div class="gt-diff-note">Fark yok — dosya değişmemiş görünüyor.</div></div>`;
    }
    return `<div class="gt-diff">${head}<pre class="gt-diff-body">${patchLines(diff.text)}</pre>${diff.truncated ? '<div class="gt-diff-note">Fark kısaltıldı (çok büyük dosya).</div>' : ''}</div>`;
  }

  // commitHTML — commit detayı: başlık (sha · yazar · ne zaman · konu) + yama.
  function commitHTML() {
    if (!commitView) return '';
    const m = commitView.meta || {};
    const head = `<div class="gt-diff-head">
        <span>commit ${esc(commitView.sha)}</span>
        <span class="grow"></span>
        <button id="gtDiffClose" class="icon-btn" title="Commit detayını kapat">${icon('x', 13)}</button>
      </div>`;
    const meta = (m.author || m.when)
      ? `<div class="gt-commit-meta"><code>${esc(m.sha || commitView.sha)}</code><span class="gt-cmsg">${esc(m.subject || '')}</span><span class="grow"></span><span class="gt-cwhen">${esc([m.author, m.when].filter(Boolean).join(' · '))}</span></div>`
      : '';
    if (commitView.message) return `<div class="gt-diff">${head}${meta}<div class="gt-diff-note">${esc(commitView.message)}</div></div>`;
    if (commitView.empty || !String(commitView.text || '').trim()) {
      return `<div class="gt-diff">${head}${meta}<div class="gt-diff-note">Bu commit'te gösterilecek değişiklik yok (birleştirme commit'i olabilir).</div></div>`;
    }
    const note = commitView.sensitiveHidden
      ? `<div class="gt-diff-note">${commitView.sensitiveHidden} hassas dosyanın içeriği gösterilmedi.</div>` : '';
    return `<div class="gt-diff">${head}${meta}<pre class="gt-diff-body">${patchLines(commitView.text)}</pre>${commitView.truncated ? '<div class="gt-diff-note">Yama kısaltıldı (çok büyük commit).</div>' : ''}${note}</div>`;
  }

  function bodyHTML() {
    if (!status) {
      return '<div class="gt-empty">Git durumu okunuyor…</div>';
    }
    if (error && error.error === 'nogit') {
      return '<div class="gt-empty">Bu makinede `git` bulunamadı. Git kurup PATH\'e ekleyin; panel sonra kendiliğinden çalışır.</div>';
    }
    if (!status.repo) {
      return `<div class="gt-empty">
          <div>Bu çalışma alanı bir git deposu değil.</div>
          <button id="gtInit" class="btn-ghost" type="button">Depo oluştur (git init)</button>
        </div>`;
    }
    const files = Array.isArray(status.files) ? status.files : [];
    const staged = files.filter((f) => f.staged);
    const changed = files.filter((f) => !f.staged && !f.untracked);
    const fresh = files.filter((f) => f.untracked);
    const parts = [];
    parts.push(sectionHTML('Sahnelenen', staged, 'staged', staged.length ? 'unstageAll' : ''));
    parts.push(sectionHTML('Değişen', changed, 'changed', changed.length ? 'stageAll' : ''));
    parts.push(sectionHTML('İzlenmeyen', fresh, 'fresh', ''));
    if (!files.length) parts.push('<div class="gt-clean">Çalışma ağacı temiz — commit\'lenecek bir şey yok.</div>');
    parts.push(diffHTML());
    parts.push(commitHTML());
    if (commits.length) {
      parts.push(`<div class="gt-sec">
          <div class="gt-sec-head"><span>Son commit'ler</span><span class="grow"></span><span class="gt-count">${commits.length}</span></div>
          ${commits.map((c) => `<div class="gt-commit-row-item${commitView && commitView.sha === c.sha ? ' on' : ''}" data-gt="commit" data-sha="${esc(c.sha || '')}" title="Commit detayını göster">
            <code>${esc(c.sha || '')}</code>
            <span class="gt-cmsg" title="${esc(c.subject || '')}">${esc(c.subject || '')}</span>
            <span class="gt-cwhen">${esc(c.when || '')}</span>
          </div>`).join('')}
        </div>`);
    }
    return parts.join('');
  }

  function sumHTML() {
    const a = ((stats && stats.worktree && stats.worktree.add) || 0) + ((stats && stats.staged && stats.staged.add) || 0);
    const d = ((stats && stats.worktree && stats.worktree.del) || 0) + ((stats && stats.staged && stats.staged.del) || 0);
    if (!a && !d) return '';
    return `<span class="gt-sum">${a ? `<span class="gt-add">+${a}</span>` : ''}${d ? `<span class="gt-del">−${d}</span>` : ''}</span>`;
  }

  function render() {
    branchBar();
    const body = $('gtBody');
    const info = $('gtInfo');
    if (body) body.innerHTML = bodyHTML();
    const ta = $('gtMsg');
    const btn = $('gtCommit');
    const amendBox = $('gtAmend');
    const amend = !!(amendBox && amendBox.checked);
    if (btn) {
      const stagedCount = status && status.repo ? (status.counts ? status.counts.staged : 0) : 0;
      const empty = !ta || !String(ta.value || '').trim();
      // Amend'de sahne boş olsa da çalışır (yalnız mesaj düzeltmesi).
      btn.disabled = busy || empty || (!stagedCount && !amend);
      btn.textContent = amend ? 'Düzelt' : 'Commit';
      btn.title = empty ? 'Commit mesajı yazın'
        : (!stagedCount && !amend ? 'Önce değişiklikleri sahneleyin'
          : (amend ? 'Son commit\'i bu mesajla değiştir' : 'Sahnelenenleri commit\'le'));
    }
    const hint = $('gtCommitHint');
    if (hint) {
      if (!status || !status.repo) hint.textContent = '';
      else if (busy) hint.textContent = 'işleniyor…';
      else if (amend) hint.textContent = 'son commit düzeltilecek';
      else hint.textContent = status.counts && status.counts.staged
        ? `${status.counts.staged} dosya sahnelendi`
        : 'Sahne boş';
    }
    if (info) {
      const ws = workspace();
      const parts = [];
      if (status && status.repo) {
        parts.push(`toplam ${(status.files || []).length} değişiklik`);
        if (status.counts) parts.push(`${status.counts.staged} sahne · ${status.counts.unstaged} çalışma · ${status.counts.untracked} yeni`);
      }
      if (ws) parts.push(ws);
      info.textContent = parts.join(' · ');
    }
    const sumBox = $('gtSum');
    if (sumBox) sumBox.innerHTML = sumHTML();
  }

  // ── eylemler ────────────────────────────────────────────────────────────

  function armDiscard(path) {
    armed = path;
    if (armedTimer) clearTimeout(armedTimer);
    armedTimer = setTimeout(() => { armed = ''; render(); }, 4000);
    render();
  }

  function clearArmed() {
    armed = '';
    if (armedTimer) { clearTimeout(armedTimer); armedTimer = null; }
  }

  function armBranchDelete(name) {
    branchArm = name;
    if (branchTimer) clearTimeout(branchTimer);
    branchTimer = setTimeout(() => { branchArm = ''; render(); }, 4000);
    render();
  }

  function clearBranchArm() {
    branchArm = '';
    if (branchTimer) { clearTimeout(branchTimer); branchTimer = null; }
  }

  async function runWrite(fn, okMsg) {
    if (busy) return { ok: false, message: 'İşlem sürüyor' };
    busy = true;
    render();
    let res;
    try { res = await fn(); } catch (e) { res = { ok: false, message: String((e && e.message) || e) }; }
    busy = false;
    if (res && res.ok) {
      if (okMsg) toast(okMsg);
    } else {
      const msg = (res && res.message) || 'Git komutu başarısız';
      toast(msg, 'err');
    }
    await refresh();
    return res || { ok: false };
  }

  async function onBodyClick(e) {
    // Menü dışına tıklama menüyü kapatır (dal satırı kendi dinleyicisinde).
    const b = e.target.closest('[data-gt]');
    if (!e.target.closest('.gt-bmenu-wrap') && branchMenuOpen && !(b && String(b.getAttribute('data-gt')).startsWith('branch'))) {
      branchMenuOpen = false; render();
    }
    if (e.target.closest('#gtInit')) {
      await runWrite(() => api().gitInit(workspace()), 'Depo oluşturuldu');
      return;
    }
    if (e.target.closest('#gtDiffClose')) { diff = null; commitView = null; render(); return; }
    if (e.target.closest('#gtDiffWsToggle')) {
      ignoreWhitespace = !ignoreWhitespace;
      if (diff) await showDiff(diff.path, diff.staged, diff.untracked);
      return;
    }
    if (!b) return;
    const act = b.getAttribute('data-gt');
    const path = b.getAttribute('data-path') || '';
    const ws = workspace();
    const a = api();
    if (!a || !ws) return;
    if (act === 'diff') { await showDiff(path, b.getAttribute('data-staged') === '1', b.getAttribute('data-untracked') === '1'); return; }
    if (act === 'commit') { await showCommit(b.getAttribute('data-sha') || ''); return; }
    if (act === 'arm') { armDiscard(path); return; }
    if (act === 'stage') { clearArmed(); await runWrite(() => a.gitStage(ws, [path]), 'Sahneye alındı: ' + path); return; }
    if (act === 'unstage') { clearArmed(); await runWrite(() => a.gitUnstage(ws, [path]), 'Sahneden çıkarıldı: ' + path); return; }
    if (act === 'discard') {
      const p = path;
      clearArmed();
      await runWrite(() => a.gitDiscard(ws, [p]), 'Geri alındı: ' + p);
      return;
    }
    if (act === 'stageAll') {
      const files = (status.files || []).filter((f) => !f.staged && !f.untracked).map((f) => f.path);
      if (!files.length) return;
      clearArmed();
      await runWrite(() => a.gitStage(ws, files), `${files.length} dosya sahnelendi`);
      return;
    }
    if (act === 'unstageAll') {
      const files = (status.files || []).filter((f) => f.staged).map((f) => f.path);
      if (!files.length) return;
      clearArmed();
      await runWrite(() => a.gitUnstage(ws, files), `${files.length} dosya sahneden çıkarıldı`);
      return;
    }
    if (act === 'branchArm') { armBranchDelete(b.getAttribute('data-branch') || ''); return; }
    if (act === 'branchDelete' || act === 'branchDeleteForce') {
      const name = b.getAttribute('data-branch') || '';
      clearBranchArm();
      branchMenuOpen = false;
      const force = act === 'branchDeleteForce';
      const res = await runWrite(() => call('gitBranchDelete', ws, name, { force }), `Dal silindi: ${name}`);
      // Birleştirilmemiş dal korunur: kullanıcı "zorla" ile açıkça isteyebilir.
      if (res && !res.ok && res.error === 'unmerged') {
        branchMenuOpen = true;
        branchArm = name;
        render();
      }
      return;
    }
    if (act === 'branchRenameOpen') {
      branchMenuOpen = false;
      branchRename = true;
      render();
      const inp = $('gtRenameName');
      if (inp) { inp.focus(); inp.select(); }
      return;
    }
    if (act === 'fetch') { await runWrite(() => call('gitFetch', ws, ''), 'Uzak güncellendi'); return; }
    if (act === 'pull') { await runWrite(() => call('gitPull', ws, {}), 'Uzaktan çekildi'); return; }
    if (act === 'push') { await runWrite(() => call('gitPush', ws, {}), 'Uzağa gönderildi'); return; }
    if (act === 'remoteAddOpen') { remoteAddOpen = true; render(); const i = $('gtRemoteUrl'); if (i) i.focus(); return; }
  }

  async function doCommit() {
    const a = api();
    const ws = workspace();
    const ta = $('gtMsg');
    if (!a || !ws || !ta) return;
    const message = String(ta.value || '').trim();
    if (!message) { toast('Commit mesajı boş', 'err'); return; }
    const amendBox = $('gtAmend');
    const amend = !!(amendBox && amendBox.checked);
    const res = await runWrite(() => a.gitCommit(ws, { message, amend }), amend ? 'Son commit düzeltildi' : 'Commit oluşturuldu');
    // Mesaj YALNIZ commit gerçekten oluştuysa temizlenir; düşen bir commit'te
    // kullanıcının yazdığı metin kaybolmamalı. Amend tek atımdır: sonraki
    // commit normal olsun diye anahtar kendini kurar.
    if (res && res.ok) {
      ta.value = '';
      if (amendBox) amendBox.checked = false;
    }
    render();
  }

  async function switchTo(name, create) {
    const a = api();
    const ws = workspace();
    if (!a || !ws || !name) return;
    await runWrite(() => a.gitSwitch(ws, name, !!create), create ? 'Dal oluşturuldu: ' + name : 'Dal: ' + name);
  }

  function onBranchClick(e) {
    // Dal satırının İÇİNDE çizilen eylem düğmeleri (Yenile/Çek/Gönder, "Uzak
    // ekle", dal menüsü satırları) gövde dinleyicisine DÜŞMEZ — menü ve eşitleme
    // satırı `#gtBranch` içindedir. Bu yüzden `data-gt` taşıyan her tıklama aynı
    // dağıtıcıya yönlendirilir; id tabanlı satırlar (aşağısı) kendi yolunda kalır.
    if (e.target.closest('[data-gt]')) { onBodyClick(e); return; }
    if (e.target.closest('#gtBranchMenu')) {
      branchMenuOpen = !branchMenuOpen;
      if (branchMenuOpen) { branchRename = false; newBranchOpen = false; }
      render();
      return;
    }
    if (e.target.closest('#gtNewBranch')) {
      newBranchOpen = !newBranchOpen;
      branchRename = false;
      branchMenuOpen = false;
      render();
      const inp = $('gtNewName');
      if (inp) inp.focus();
      return;
    }
    if (e.target.closest('#gtNewCancel')) { newBranchOpen = false; render(); return; }
    if (e.target.closest('#gtNewGo')) {
      const inp = $('gtNewName');
      const name = inp ? String(inp.value || '').trim() : '';
      if (!name) { toast('Dal adı yazın', 'err'); return; }
      newBranchOpen = false;
      switchTo(name, true);
      return;
    }
    if (e.target.closest('#gtRenameCancel')) { branchRename = false; render(); return; }
    if (e.target.closest('#gtRenameGo')) {
      const inp = $('gtRenameName');
      const next = inp ? String(inp.value || '').trim() : '';
      if (!next) { toast('Dal adı yazın', 'err'); return; }
      const from = (status && status.branch) || '';
      branchRename = false;
      runWrite(() => call('gitBranchRename', workspace(), from, next), `Dal adı: ${next}`);
      return;
    }
    if (e.target.closest('#gtRemoteCancel')) { remoteAddOpen = false; render(); return; }
    if (e.target.closest('#gtRemoteGo')) {
      const inp = $('gtRemoteUrl');
      const url = inp ? String(inp.value || '').trim() : '';
      if (!url) { toast('Uzak adres yazın', 'err'); return; }
      remoteAddOpen = false;
      runWrite(() => call('gitRemoteAdd', workspace(), url, ''), 'Uzak depo eklendi');
      return;
    }
    if (e.target.closest('#gtNewName') && e.key === 'Enter') {
      const inp = $('gtNewName');
      const name = inp ? String(inp.value || '').trim() : '';
      if (name) { newBranchOpen = false; switchTo(name, true); }
      return;
    }
    if (e.target.closest('#gtRenameName') && e.key === 'Enter') {
      const inp = $('gtRenameName');
      const next = inp ? String(inp.value || '').trim() : '';
      if (!next) return;
      const from = (status && status.branch) || '';
      branchRename = false;
      runWrite(() => call('gitBranchRename', workspace(), from, next), `Dal adı: ${next}`);
      return;
    }
    if (e.target.closest('#gtRemoteUrl') && e.key === 'Enter') {
      const inp = $('gtRemoteUrl');
      const url = inp ? String(inp.value || '').trim() : '';
      if (!url) return;
      remoteAddOpen = false;
      runWrite(() => call('gitRemoteAdd', workspace(), url, ''), 'Uzak depo eklendi');
    }
  }

  // ── yaşam döngüsü ───────────────────────────────────────────────────────

  function isActive() {
    return !!(window.RemonaSideDock && typeof window.RemonaSideDock.isActive === 'function' && window.RemonaSideDock.isActive('git'));
  }

  function onEnter() { refresh(); }

  function onLeave() {
    clearArmed(); clearBranchArm();
    diff = null; commitView = null;
    branchMenuOpen = false; branchRename = false; newBranchOpen = false; remoteAddOpen = false;
  }

  // onScope — sohbet değişti: bu çalışma alanının durumu bambaşka olabilir.
  function onScope() {
    clearArmed(); clearBranchArm();
    diff = null; commitView = null;
    branchMenuOpen = false; branchRename = false; newBranchOpen = false; remoteAddOpen = false;
    if (isActive()) refresh();
  }

  // badge — sekme rozeti: değişen dosya sayısı (temiz depoda rozet yok).
  function badge() {
    return status && status.repo && Array.isArray(status.files) ? status.files.length : 0;
  }

  function bind() {
    const r = $('gtRefresh');
    if (r) r.addEventListener('click', () => refresh());
    const c = $('gtClose');
    if (c) c.addEventListener('click', () => {
      onLeave();
      if (window.RemonaSideDock) window.RemonaSideDock.leave('git');
    });
    const body = $('gtBody');
    if (body) body.addEventListener('click', onBodyClick);
    const bar = $('gtBranch');
    if (bar) {
      bar.addEventListener('click', onBranchClick);
      bar.addEventListener('keydown', (e) => { if (e.key === 'Enter') onBranchClick(e); });
      bar.addEventListener('change', (e) => {
        if (e.target && e.target.id === 'gtBranchSel') {
          const name = String(e.target.value || '').trim();
          const cur = status && status.branch;
          if (name && name !== cur) switchTo(name, false);
        }
      });
    }
    const ta = $('gtMsg');
    if (ta) {
      ta.addEventListener('input', () => render());
      ta.addEventListener('keydown', (e) => {
        // Ctrl+Enter commit (tek satırlık mesajlarda Enter serbest kalsın).
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); doCommit(); }
      });
    }
    const btn = $('gtCommit');
    if (btn) btn.addEventListener('click', doCommit);
    const am = $('gtAmend');
    if (am) am.addEventListener('change', () => render());
    // Menü dışına tıklama: menüyü kapat (panel dışı dahil).
    document.addEventListener('click', (e) => {
      if (!branchMenuOpen) return;
      if (e.target.closest && e.target.closest('.gt-bmenu-wrap')) return;
      branchMenuOpen = false;
      render();
    });
  }

  // state — teşhis/kontrol (tools/git-check.mjs): panelin GERÇEK durumu.
  function state() {
    return {
      active: isActive(),
      workspace: workspace(),
      repo: !!(status && status.repo),
      branch: (status && status.branch) || '',
      upstream: (status && status.upstream) || '',
      counts: status && status.counts ? { ...status.counts } : null,
      files: (status && Array.isArray(status.files)) ? status.files.length : 0,
      branches: branches.length,
      commits: commits.length,
      remotes: remotes.length,
      remoteDefault,
      stats: stats ? {
        add: ((stats.worktree && stats.worktree.add) || 0) + ((stats.staged && stats.staged.add) || 0),
        del: ((stats.worktree && stats.worktree.del) || 0) + ((stats.staged && stats.staged.del) || 0),
      } : null,
      diff: diff ? { path: diff.path, staged: !!diff.staged, chars: String(diff.text || '').length } : null,
      commitView: commitView ? { sha: commitView.sha, chars: String(commitView.text || '').length } : null,
      branchMenuOpen,
      branchRename,
      remoteAddOpen,
      armed,
      branchArm,
      busy,
      error: error ? error.error : null,
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind, { once: true });
  else bind();

  window.RemonaGit = {
    init(apiObj) { A = apiObj; },
    refresh,
    render,
    onEnter,
    onLeave,
    onScope,
    isActive,
    badge,
    state,
    workspace,
  };
})();
