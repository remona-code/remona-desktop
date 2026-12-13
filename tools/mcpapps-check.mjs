// reMona — MCP Apps kapısı (`io.modelcontextprotocol/ui`).
//
// Neyi ölçer:
//   · sözleşme sabitleri ZCode 3.16.2 ile birebir mi (uzantı, MIME, URI öneki),
//   · `_meta` okuma zinciri: ui.resourceUri → "ui/resourceUri" → openai uyumu,
//   · CSP köken doğrulaması (yalnız https/wss + 127.0.0.1 http/ws, yol/sorgu yok),
//   · üretilen politikanın KATILIĞI: bildirilmeyen her şey kapalı,
//   · GÜVENLİK NEGATİFLERİ: sunucu `allow-same-origin` istese de verilmez,
//     onaylanmayan izin `allow` niteliğine girmez, sunucunun gevşek CSP meta'sı
//     silinir, `connect-src` bildirilmeyen kökene açılmaz.
//
// Kapı duyarlılığı: her güvenlik iddiası, İHLAL EDEN bir girdiyle birlikte
// yazıldı (kötü değer verildiğinde iddia düşer). Bu yüzden aşağıdaki
// "SALDIRI" başlıklı bloklar gerçek regresyon dedektörleridir.
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const A = require(path.join(appDir, 'providers', 'mcpapps.js'));

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

// ── 1. sözleşme sabitleri ──────────────────────────────────────────────────
check('sabit: uzantı adı', A.EXTENSION === 'io.modelcontextprotocol/ui', A.EXTENSION);
check('sabit: MIME', A.APP_MIME === 'text/html;profile=mcp-app', A.APP_MIME);
check('sabit: URI öneki', A.URI_PREFIX === 'ui://', A.URI_PREFIX);
check('sabit: _meta anahtarı', A.URI_META_KEY === 'ui/resourceUri', A.URI_META_KEY);
check('sabit: URI tavanı 2048', A.MAX_URI === 2048, A.MAX_URI);
check('sabit: görüntüleme kipleri', A.DISPLAY_MODES.join(',') === 'inline,fullscreen,pip');
check('sabit: izinler', A.PERMISSIONS.join(',') === 'camera,microphone,geolocation,clipboardWrite');
check('sabit: varsayılan görünürlük', A.DEFAULT_VISIBILITY.join(',') === 'model,app');

// ── 2. readResourceUri ─────────────────────────────────────────────────────
check('uri: geçerli', A.readResourceUri('ui://widget/weather') === 'ui://widget/weather');
check('uri: boşluk kırpılır', A.readResourceUri('  ui://a/b  ') === 'ui://a/b');
check('uri: yanlış önek reddedilir', A.readResourceUri('https://evil/x') === null);
check('uri: dize değilse null', A.readResourceUri(42) === null);
check('uri: 2048 tavanı', A.readResourceUri('ui://' + 'a'.repeat(2044)) === null);
check('uri: tam 2048 kabul', A.readResourceUri('ui://' + 'a'.repeat(2043)).length === 2048);

// ── 3. readVisibility / readDisplayMode ────────────────────────────────────
check('görünürlük: yoksa varsayılan', A.readVisibility(undefined).join(',') === 'model,app');
check('görünürlük: yalnız app', A.readVisibility(['app']).join(',') === 'app');
check('görünürlük: tanınmayan atılır', A.readVisibility(['app', 'kernel']).join(',') === 'app');
check('görünürlük: boş liste varsayılana döner', A.readVisibility([]).join(',') === 'model,app');
check('görünürlük: yinelenen tekilleşir', A.readVisibility(['app', 'app']).join(',') === 'app');
check('kip: geçerli', A.readDisplayMode('fullscreen') === 'fullscreen');
check('kip: geçersiz undefined', A.readDisplayMode('tab') === undefined);

// ── 4. normalizeCspOrigin — SALDIRI yüzeyi ─────────────────────────────────
check('köken: https', A.normalizeCspOrigin('https://api.example.com') === 'https://api.example.com');
check('köken: wss', A.normalizeCspOrigin('wss://rt.example.com') === 'wss://rt.example.com');
check('köken: yerel http kabul', A.normalizeCspOrigin('http://127.0.0.1:3000') === 'http://127.0.0.1:3000');
check('köken: düz http REDDEDİLİR', A.normalizeCspOrigin('http://api.example.com') === null);
check('köken: yol reddedilir', A.normalizeCspOrigin('https://a.com/steal') === null);
check('köken: sorgu reddedilir', A.normalizeCspOrigin('https://a.com/?x=1') === null);
check('köken: kimlik bilgisi reddedilir', A.normalizeCspOrigin('https://u:p@a.com') === null);
check('köken: data: reddedilir', A.normalizeCspOrigin('data:text/html,x') === null);
check('köken: javascript: reddedilir', A.normalizeCspOrigin('javascript:alert(1)') === null);
check('köken: kök eğik çizgi kabul', A.normalizeCspOrigin('https://a.com/') === 'https://a.com');
check('köken: 512 tavanı', A.readOriginList(['https://a.com/' + 'x'.repeat(600)]) === undefined);
check('köken listesi: tekilleşir', A.readOriginList(['https://a.com', 'https://a.com/']).length === 1);

// ── 5. readCsp — camel / snake / yedek ─────────────────────────────────────
{
  const c = A.readCsp({ connectDomains: ['https://a.com'] }, null);
  check('csp: camelCase okunur', c && c.connectDomains[0] === 'https://a.com');
  const s = A.readCsp({ connect_domains: ['https://b.com'] }, null);
  check('csp: snake_case okunur', s && s.connectDomains[0] === 'https://b.com');
  const o = A.readCsp(null, { connect_domains: ['https://c.com'] });
  check('csp: yedek nesne okunur', o && o.connectDomains[0] === 'https://c.com');
  check('csp: hiç alan yoksa undefined', A.readCsp({}, null) === undefined);
  check('csp: boş dizi undefined', A.readCsp({ connectDomains: [] }, null) === undefined);
  const mixed = A.readCsp({ connectDomains: ['https://a.com'], frameDomains: ['https://b.com'] }, null);
  check('csp: iki alan birlikte', mixed.connectDomains && mixed.frameDomains);
}

// ── 6. normalizeUiMeta ─────────────────────────────────────────────────────
{
  const full = A.normalizeUiMeta({
    ui: {
      resourceUri: 'ui://app/main',
      visibility: ['app'],
      csp: { connectDomains: ['https://api.example.com'] },
      prefersBorder: true,
      surface: 'dashboard',
      preferredModelDisplayMode: 'pip',
    },
  });
  check('meta: resourceUri', full && full.resourceUri === 'ui://app/main');
  check('meta: görünürlük', full.visibility.join(',') === 'app');
  check('meta: csp taşınır', full.csp.connectDomains[0] === 'https://api.example.com');
  check('meta: prefersBorder', full.prefersBorder === true);
  check('meta: surface', full.surface === 'dashboard');
  check('meta: kip standart ui alanından', full.preferredDisplayMode === 'pip');

  const flat = A.normalizeUiMeta({ 'ui/resourceUri': 'ui://app/x' });
  check('meta: düz anahtar okunur', flat && flat.resourceUri === 'ui://app/x');
  check('meta: kaynak yoksa null', A.normalizeUiMeta({ ui: {} }) === null);
  check('meta: nesne değilse null', A.normalizeUiMeta(null) === null);
  check('meta: geçersiz surface atılır', A.normalizeUiMeta({ ui: { resourceUri: 'ui://a', surface: 'bad surface!' } }).surface === undefined);
  // Öncelik: ui.resourceUri düz anahtarı EZER.
  const pri = A.normalizeUiMeta({ ui: { resourceUri: 'ui://first' }, 'ui/resourceUri': 'ui://second' });
  check('meta: ui.resourceUri öncelikli', pri.resourceUri === 'ui://first');
}

// ── 7. readResourceMeta ────────────────────────────────────────────────────
{
  const m = A.readResourceMeta({ ui: { heightHint: 640, minFrameHeight: 120, prefersBorder: false, permissions: ['camera', 'geolocation', 'root'] } });
  check('kaynak meta: heightHint', m.heightHint === 640);
  check('kaynak meta: minFrameHeight', m.minFrameHeight === 120);
  check('kaynak meta: prefersBorder false', m.prefersBorder === false);
  check('kaynak meta: tanınmayan izin atılır', m.permissions.join(',') === 'camera,geolocation');
  check('kaynak meta: boş nesne', Object.keys(A.readResourceMeta(null)).length === 0);
  check('kaynak meta: negatif yükseklik yok sayılır', A.readResourceMeta({ heightHint: -5 }).heightHint === undefined);
  check('kaynak meta: aşırı yükseklik kırpılır', A.readResourceMeta({ heightHint: 999999 }).heightHint === 20000);
}

// ── 8. isAppMime ──────────────────────────────────────────────────────────
check('mime: tam eşleşme', A.isAppMime('text/html;profile=mcp-app'));
check('mime: charset ile', A.isAppMime('text/html; charset=utf-8; profile=mcp-app'));
check('mime: profile tırnaklı', A.isAppMime('text/html; profile="mcp-app"'));
check('mime: düz html DEĞİL', A.isAppMime('text/html') === false);
check('mime: başka profil DEĞİL', A.isAppMime('text/html;profile=widget') === false);
check('mime: boş değil', A.isAppMime('') === false);

// ── 9. cspHeader — katılık ────────────────────────────────────────────────
{
  const bare = A.cspHeader({}, {});
  check('csp: default-src none', bare.includes("default-src 'none'"));
  check('csp: connect bildirilmezse none', bare.includes("connect-src 'none'"));
  check('csp: frame bildirilmezse none', bare.includes("frame-src 'none'"));
  check('csp: base-uri none', bare.includes("base-uri 'none'"));
  check('csp: object-src none', bare.includes("object-src 'none'"));
  check('csp: form-action none', bare.includes("form-action 'none'"));
  check('csp: worker-src none', bare.includes("worker-src 'none'"));
  check('csp: varsayılan unsafe-eval YOK', !bare.includes("'unsafe-eval'"));
  check('csp: img data: içerir', bare.includes("img-src data:"));
  const withCsp = A.cspHeader({ connectDomains: ['https://api.example.com'] }, {});
  check('csp: connect bildirilince açılır', withCsp.includes('connect-src https://api.example.com'));
  const evalOk = A.cspHeader({}, { unsafeEval: true });
  check('csp: relaxations.unsafeEval açıkça verilince', evalOk.includes("'unsafe-eval'"));
  const wasm = A.cspHeader({}, { wasmUnsafeEval: true });
  check('csp: wasm-unsafe-eval ayrı', wasm.includes("'wasm-unsafe-eval'"));
  // SALDIRI: data: connect-src'e asla girmez (fetch ile sızdırma yolu).
  check('SALDIRI: data: connect-src içinde YOK', !withCsp.includes("connect-src data:"));
}

// ── 10. injectCspMeta ─────────────────────────────────────────────────────
{
  const head = A.injectCspMeta('<html><head><title>x</title></head><body>y</body></html>', "default-src 'none'");
  check('enjeksiyon: head içine', head.indexOf('<head><meta http-equiv') === 0 || /<head><meta http-equiv/.test(head));
  check('enjeksiyon: politika yazıldı', head.includes("content=\"default-src 'none'\""));
  const noHead = A.injectCspMeta('<html><body>y</body></html>', "default-src 'none'");
  check('enjeksiyon: head yoksa üretilir', noHead.includes('<head><meta http-equiv'));
  const bare = A.injectCspMeta('<div>x</div>', "default-src 'none'");
  check('enjeksiyon: html yoksa başa', bare.startsWith('<meta http-equiv'));
  // SALDIRI: sunucunun gevşek meta'sı SİLİNİR (tek CSP meta kalır).
  const hostile = A.injectCspMeta(
    '<html><head><meta http-equiv="Content-Security-Policy" content="default-src *"><title>x</title></head></html>',
    "default-src 'none'",
  );
  const metas = (hostile.match(/http-equiv/gi) || []).length;
  check('SALDIRI: sunucu CSP meta\'sı silinir', metas === 1, `meta sayısı ${metas}`);
  check('SALDIRI: gevşek politika metni kalmadı', !hostile.includes('default-src *'));
  const quoted = A.injectCspMeta('<html><head></head></html>', "img-src 'self'");
  check('enjeksiyon: tırnak kaçırılır', !/content="[^"]*"[^>]*content/.test(quoted));
}

// ── 11. allowAttribute — varsayılan kapalı ────────────────────────────────
check('izin: bildirim yoksa boş', A.allowAttribute(undefined, ['camera']) === '');
check('izin: onay yoksa boş', A.allowAttribute(['camera'], undefined) === '');
check('izin: onaylanan verilir', A.allowAttribute(['camera'], ['camera']) === "camera 'src'");
check('izin: onaylanmayan verilmez', A.allowAttribute(['camera', 'microphone'], ['camera']) === "camera 'src'");
check('izin: clipboardWrite eşlenir', A.allowAttribute(['clipboardWrite'], ['clipboardWrite']) === "clipboard-write 'src'");
check('izin: tanınmayan istenemez', A.allowAttribute(['root'], ['root']) === '');

// ── 12. buildSurface ──────────────────────────────────────────────────────
{
  const bad = A.buildSurface({ mimeType: 'text/html', html: '<b>x</b>' });
  check('yüzey: düz html reddedilir', bad.ok === false);
  check('yüzey: ret gerekçesi var', typeof bad.reason === 'string' && bad.reason.length > 0);
  const empty = A.buildSurface({ mimeType: A.APP_MIME, html: '   ' });
  check('yüzey: boş html reddedilir', empty.ok === false);
  const huge = A.buildSurface({ mimeType: A.APP_MIME, html: 'x'.repeat(A.MAX_HTML + 1) });
  check('yüzey: 16MB tavanı', huge.ok === false);

  const s = A.buildSurface({
    mimeType: A.APP_MIME,
    html: '<html><head></head><body>app</body></html>',
    descriptor: { resourceUri: 'ui://a/b', preferredDisplayMode: 'fullscreen', csp: { connectDomains: ['https://api.example.com'] } },
    resourceMeta: { heightHint: 500, permissions: ['camera'] },
  });
  check('yüzey: kabul', s.ok === true);
  check('yüzey: sandbox allow-scripts', s.sandbox === 'allow-scripts');
  check('SALDIRI: allow-same-origin ASLA', !s.sandbox.includes('allow-same-origin'));
  check('yüzey: izin onaylanmadan boş', s.allow === '');
  check('yüzey: yükseklik ipucu', s.height === 500);
  check('yüzey: kip', s.displayMode === 'fullscreen');
  check('yüzey: politika html içinde', s.html.includes("connect-src https://api.example.com"));
  check('yüzey: csp nesnesi döner', s.csp.connectDomains[0] === 'https://api.example.com');
  check('yüzey: izin listesi raporlanır', s.permissions.join(',') === 'camera');

  const approved = A.buildSurface({
    mimeType: A.APP_MIME,
    html: '<html><head></head><body>app</body></html>',
    resourceMeta: { permissions: ['camera', 'microphone'] },
    approvedPermissions: ['microphone'],
  });
  check('yüzey: onaylanan izin allow\'a girer', approved.allow === "microphone 'src'");

  // SALDIRI: sunucu descriptor'ında sahte sandbox/allow alanları taşısa da
  // çıktı DEĞİŞMEZ (alanlar yok sayılır).
  const hostile = A.buildSurface({
    mimeType: A.APP_MIME,
    html: '<html><head></head><body>app</body></html>',
    descriptor: { sandbox: 'allow-scripts allow-same-origin allow-top-navigation', allow: 'camera; microphone; geolocation' },
  });
  check('SALDIRI: sunucu sandbox alanı yok sayılır', hostile.sandbox === 'allow-scripts');
  check('SALDIRI: sunucu allow alanı yok sayılır', hostile.allow === '');

  const defaults = A.buildSurface({ mimeType: A.APP_MIME, html: '<b>a</b>' });
  check('yüzey: varsayılan yükseklik 360', defaults.height === 360);
  check('yüzey: varsayılan kip inline', defaults.displayMode === 'inline');
  check('yüzey: minHeight varsayılanı', defaults.minHeight === 80);
  check('yüzey: prefersBorder varsayılan açık', defaults.prefersBorder === true);
}

// ── 13. istemci yetenekleri ───────────────────────────────────────────────
{
  const caps = A.buildClientCapabilities();
  check('yetenek: uzantı anahtarı', !!caps.extensions[A.EXTENSION]);
  check('yetenek: mime listesi', caps.extensions[A.EXTENSION].mimeTypes[0] === A.APP_MIME);
  check('yetenek: başka uzantı yok', Object.keys(caps.extensions).length === 1);
}

// ── 14. appVisibleTo / appKey ─────────────────────────────────────────────
check('görünürlük kapısı: app yoksa false', A.appVisibleTo({ visibility: ['model'] }) === false);
check('görünürlük kapısı: app varsa true', A.appVisibleTo({ visibility: ['model', 'app'] }) === true);
check('görünürlük kapısı: tanımsızsa true', A.appVisibleTo({}) === true);
check('anahtar: sunucu ve uri ayrışır', A.appKey('s1', 'ui://a') !== A.appKey('s2', 'ui://a'));

// ── 15. İTTİFAK: yüzey ↔ main ↔ preload ↔ renderer ────────────────────────
//
// Sessiz kopma riski burada: bir uç yeniden adlandırılır, diğer taraf eski
// kanalı çağırır ve uygulama "hiç açılmıyor" olur — hiçbir hata görünmeden.
// Bu blok üç tarafın aynı kanalı ve aynı sözleşmeyi kullandığını ölçer.
{
  const fs = await import('node:fs');
  const read = (rel) => {
    try { return fs.readFileSync(path.join(appDir, rel), 'utf8'); } catch { return ''; }
  };
  const api = read('shared/remona-api.js');
  const main = read('main.js');
  const pre = read('preload.js');
  const rApp = read('renderer/app.js');
  const rMod = read('renderer/mcpapp.js');
  const html = read('renderer/index.html');
  const agent = read('providers/agent.js');
  const mcpSrc = read('providers/mcp.js');

  check('ittifak: yüzeyde mcpApp → mcp:app', /mcpApp:\s*\{\s*channel:\s*'mcp:app'/.test(api));
  check('ittifak: preload alanı üretilmiş', /"mcpApp":\s*\{/.test(pre));
  check('ittifak: preload elle düzenlenmemiş', /ÜRETİLDİ/.test(pre));
  check('ittifak: main kanalı bağlı', /ipcMain\.handle\('mcp:app'/.test(main));
  check('ittifak: main readApp çağırıyor', /mcp\.readApp\(/.test(main));
  check('ittifak: mcp.js readApp dışa aktarıyor', /^\s{2}readApp,\s*$/m.test(mcpSrc));
  check('ittifak: mcp.js mcpapps yüklüyor', /require\('\.\/mcpapps'\)/.test(mcpSrc));
  check('ittifak: araç sonucu app taşır', /result\.app \? \{ app: result\.app \}/.test(agent));
  check('ittifak: arayüz app bildirimini saklar', /part\.app\s*&&\s*part\.app\.resourceUri/.test(rApp));
  check('ittifak: kartta uygulama düğmesi', /data-tool-app=/.test(rApp));
  check('ittifak: tıklama yolu bağlı', /dataset\.toolApp/.test(rApp));
  check('ittifak: yüzey RemonaMcpApp yayınlar', /window\.RemonaMcpApp\s*=/.test(rMod));
  check('ittifak: yüzey doğru kanalı çağırır', /window\.remona\.mcpApp\(/.test(rMod));
  check('ittifak: yüzey iframe sandbox kurar', /setAttribute\('sandbox'/.test(rMod));
  check('ittifak: yüzey harici URL yüklemez', !/\.src\s*=\s*String/.test(rMod));
  check('ittifak: yüzey postMessage dinlemez', !/addEventListener\('message'/.test(rMod));
  check('ittifak: index.html modülü yükler', /<script src="mcpapp\.js"><\/script>/.test(html));
  check('ittifak: mcpapp.js app.js\'ten ÖNCE', html.indexOf('src="mcpapp.js"') > 0
    && html.indexOf('src="mcpapp.js"') < html.indexOf('src="app.js"'));
}

// ── rapor ─────────────────────────────────────────────────────────────────
const passed = results.filter((r) => r.ok).length;
const failed = results.filter((r) => !r.ok);
console.log('=== mcpapps-check ===');
for (const f of failed) console.log(`FAIL ${f.name}${f.detail ? ` — ${f.detail}` : ''}`);
console.log(`${passed}/${results.length} geçti`);
process.exit(failed.length ? 1 : 0);
