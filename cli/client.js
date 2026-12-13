// reMona — komut satırı istemcisi (loopback ağ geçidine konuşur).
//
// Neden HTTP'ye gidilir, ajan doğrudan çağrılmazken: `runLocalAgent` önünde
// bir dizi karar vardır ve hepsi gateway'de TEK yerde toplanmıştır —
// kimlik/anahtar ön kontrolü, ücretsiz hat kimlik denetimi, arama kanalı
// seçimi (yerleşik arama mı kendi arama altyapımız mı), anahtar yenileme ve
// onay/soru kapıları. Komut bu kararların KENDİ kopyasını yapsaydı aynı özellik
// iki yerde farklı davranırdı. Burada konuşulan sözleşme masaüstü
// renderer'ının konuştuğu sözleşmenin ta kendisidir (POST /v1/agent/run, SSE).
//
// Geçit SÜREÇ İÇİNDE açılır (127.0.0.1, rastgele port) ve her komut bittikten
// sonra kapatılır: komut kalıcı bir sunucu bırakmaz.
'use strict';

const http = require('http');
const { createProviderGateway } = require('../providers/gateway');
const { supportsLocalAgent, hasCredential, supportsOAuth } = require('../providers/catalog');

// createClient({ store, oauth, backgroundsRef, ui, log })
function createClient(opts) {
  const o = opts || {};
  const store = o.store;
  const ui = o.ui;
  const gateway = createProviderGateway({
    store,
    oauth: o.oauth || null,
    backgroundsRef: o.backgroundsRef || null,
    // Masaüstüne özgü kanallar (gömülü tarayıcı paneli, masaüstü denetimi)
    // komutta YOKTUR; ajan bu araçları şemada görmez, alırsa "kullanılamıyor"
    // hatası döner — sahte sonuç üretilmez.
    browserCall: null,
    computer: null,
    computerEnabledRef: () => false,
    log: (m) => { if (o.log) o.log(String(m)); },
  });

  let info = null;

  async function start() {
    info = await gateway.start();
    return info;
  }

  async function stop() {
    if (!info) return;
    try { await gateway.stop(); } catch { /* zaten kapalı */ }
    info = null;
  }

  // ---- düşük seviye istek ---------------------------------------------------

  function request(method, pathname, body) {
    return new Promise((resolve, reject) => {
      if (!info) return reject(new Error('ağ geçidi başlatılmadı'));
      const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
      const req = http.request({
        host: '127.0.0.1',
        port: info.port,
        method,
        path: pathname,
        headers: {
          Authorization: 'Bearer ' + info.token,
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
        },
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch { /* düz metin hata */ }
          resolve({ status: res.statusCode, json, text });
        });
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  // ---- SSE akışı (koşu) -----------------------------------------------------

  // runAgent(payload, { onEvent, onApproval, onQuestion, signal })
  //
  // onEvent(event, data) her olayda çağrılır. Onay/soru olaylarında istemci
  // kararı kendisi verir (arayüz katmanı) ve karar `/v1/agent/approve` ve
  // `/v1/agent/answer` uçlarına gönderilir — masaüstündekiyle aynı kapılar.
  function runAgent(providerId, payload, handlers) {
    const h = handlers || {};
    // Yol biçimi: /v1/p/<bağlantı kimliği>/v1/agent/run — bağlantı kimliği
    // URL'de taşınır (masaüstündeki pFetch ile aynı sözleşme). Geçit bu
    // kimlikle kaydı bulur, kapalı/anahtarsız kapıları uygular ve döngüyü ya
    // yerelde çalıştırır ya da ucun kendi ucuna iletir.
    const scoped = '/v1/p/' + encodeURIComponent(String(providerId || ''));
    return new Promise((resolve, reject) => {
      if (!info) return reject(new Error('ağ geçidi başlatılmadı'));
      const req = http.request({
        host: '127.0.0.1',
        port: info.port,
        method: 'POST',
        path: scoped + '/v1/agent/run',
        headers: {
          Authorization: 'Bearer ' + info.token,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
      }, (res) => {
        if (res.statusCode !== 200) {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let message = text;
            try { message = JSON.parse(text).error.message; } catch { /* düz metin */ }
            reject(new Error(String(message || ('HTTP ' + res.statusCode))));
          });
          return;
        }
        // SSE ayrıştırıcı: `event:` ve `data:` satırları, boş satırda olay
        // tamamlanır; `: ping` yorum satırları yok sayılır (geçidin duruş
        // yoklaması).
        let buffer = '';
        let event = '';
        let data = '';
        let settled = false;
        const finish = (err, value) => {
          if (settled) return;
          settled = true;
          try { res.destroy(); } catch { /* yoksay */ }
          if (err) reject(err); else resolve(value);
        };

        const dispatch = () => {
          if (!data) { event = ''; return; }
          let parsed = null;
          try { parsed = JSON.parse(data); } catch { parsed = null; }
          const name = event || (parsed && parsed.error ? 'error' : 'message');
          if (name === 'approval') {
            Promise.resolve(h.onApproval ? h.onApproval(parsed) : { allow: false })
              .then((decision) => request('POST', scoped + '/v1/agent/approve', {
                run_id: payload.run_id,
                id: parsed.id,
                allow: !!(decision && decision.allow),
                always: !!(decision && decision.always),
                scope: decision && decision.scope === 'always' ? 'always' : '',
                action: String((decision && decision.action) || parsed.action || ''),
              }))
              .catch(() => { /* koşu kapandıysa karar da düşer */ });
            event = ''; data = '';
            return;
          }
          if (name === 'question') {
            Promise.resolve(h.onQuestion ? h.onQuestion(parsed) : { dismissed: true })
              .then((decision) => request('POST', scoped + '/v1/agent/answer', {
                run_id: payload.run_id,
                id: parsed.id,
                ...(decision && decision.dismissed === true
                  ? { dismissed: true, message: String(decision.message || '') }
                  : { answers: (decision && decision.answers) || [] }),
              }))
              .catch(() => { /* koşu kapandıysa */ });
            event = ''; data = '';
            return;
          }
          if (h.onEvent) {
            try { h.onEvent(name, parsed || {}); } catch { /* çıktı hatası koşuyu bozmasın */ }
          }
          if (name === 'done') { event = ''; data = ''; finish(null, parsed || {}); return; }
          event = ''; data = '';
        };

        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buffer += chunk;
          let nl;
          while ((nl = buffer.indexOf('\n')) >= 0) {
            const raw = buffer.slice(0, nl).replace(/\r$/, '');
            buffer = buffer.slice(nl + 1);
            if (raw === '') { dispatch(); continue; }
            if (raw.charAt(0) === ':') continue; // yorum (ping)
            const colon = raw.indexOf(':');
            const field = colon < 0 ? raw : raw.slice(0, colon);
            const value = colon < 0 ? '' : raw.slice(colon + 1).replace(/^ /, '');
            if (field === 'event') event = value;
            else if (field === 'data') data += value;
          }
        });
        res.on('end', () => finish(null, { reason: 'closed', final_text: '', steps: 0, tool_calls: 0 }));
        res.on('error', (e) => finish(e));
      });
      req.on('error', reject);
      if (h.signal) {
        if (h.signal.aborted) req.destroy(new Error('iptal edildi'));
        else h.signal.addEventListener('abort', () => req.destroy(new Error('iptal edildi')), { once: true });
      }
      const body = Buffer.from(JSON.stringify(payload), 'utf8');
      req.setHeader('Content-Length', body.length);
      req.write(body);
      req.end();
    });
  }

  function steer(providerId, runId, text) {
    return request('POST', '/v1/p/' + encodeURIComponent(String(providerId || '')) + '/v1/agent/steer', { run_id: runId, text });
  }

  // ---- sağlayıcı işlemleri --------------------------------------------------

  async function providers() {
    const r = await request('GET', '/v1/providers');
    return (r.json && Array.isArray(r.json.providers)) ? r.json.providers : [];
  }

  async function testProvider(id) {
    const r = await request('POST', '/v1/providers/test', { id });
    return r.json || { ok: false, error: r.text };
  }

  async function refreshModels(id) {
    const r = await request('POST', '/v1/providers/models', { id });
    return r.json || { ok: false, error: r.text };
  }

  // ---- bağlantı seçimi ------------------------------------------------------
  //
  // Komut bir bağlantıyı seçmezse "coder (araç döngüsü) olan ilk etkin
  // bağlantı" kullanılır.
  //
  // "Coder olan" koşulu rendererdaki İKİ YAKLAŞIMIN BİREBİR aynısıdır:
  //   · `localAgent` → döngü komutta/ana süreçte çalışır,
  //   · `agent`      → ucun kendi /v1/agent/run ucu vardır, istek ona İLETİLİR.
  // İkisi de geçerlidir; asıl ayrım `agent === true` olanın YEREL döngüye
  // GİRMEYİSİDİR (bkz. catalog.supportsLocalAgent: kendi ucu sunan uç için
  // yerel döngü yanlış kapıdır). Bu yüzden burada `supportsLocalAgent(p)`
  // çağırmak hata olurdu — o yardımcı ham kayıt içindir.
  //
  // `--provider` verilirse kimlik/ad/taban adresinde büyük/küçük harf
  // duyarsız ARAMA yapılır; birden çok eşleşme olursa liste kullanıcıya
  // gösterilir (sessizce birini seçilmez).
  function coderCapable(p) {
    return !!(p && (p.localAgent === true || p.agent === true));
  }

  function pickProvider(list, wanted) {
    const usable = list.filter((p) => p.enabled !== false && coderCapable(p));
    if (!wanted) return usable[0] || null;
    const q = String(wanted).trim().toLowerCase();
    const hit = usable.find((p) => String(p.id || '').toLowerCase() === q)
      || usable.find((p) => String(p.name || p.label || '').toLowerCase() === q)
      || usable.find((p) => String(p.id || '').toLowerCase().includes(q))
      || usable.find((p) => String(p.name || p.label || '').toLowerCase().includes(q))
      || usable.find((p) => String(p.baseUrl || '').toLowerCase().includes(q));
    return hit || null;
  }

  // Bağlantının kullanılabilirliği: anahtar/OAuth eksikse komut neden
  // başlayamadığını net söyler (masaüstündeki ipucu diliyle aynı).
  function readiness(p) {
    if (!p) return { ok: false, reason: 'coder destekli etkin bağlantı yok' };
    if (!hasCredential(p)) {
      return {
        ok: false,
        reason: supportsOAuth(p)
          ? 'giriş yapılmamış — `remona login ' + (p.name || p.id) + '` ya da API anahtarı girin'
          : 'API anahtarı girilmemiş — `remona provider key ' + (p.name || p.id) + ' <anahtar>`',
      };
    }
    return { ok: true };
  }

  return {
    gateway, start, stop, request,
    runAgent, steer,
    providers, testProvider, refreshModels,
    pickProvider, readiness,
    info: () => info,
  };
}

module.exports = { createClient };
