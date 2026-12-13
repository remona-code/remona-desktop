// reMona — kod inceleme modu (masaüstü `review/start` eşi; ANA SÜREÇ, saf çekirdek).
//
// NEDEN: "şu değişiklikleri incele" isteği bugün normal bir sohbet turuydu;
// model yazma araçlarını kullanabiliyor, bağlam tüm depo oluyor ve çıktı
// serbest metin kalıyordu. İnceleme turu BUNDAN FARKLI bir sözleşmedir:
//
//   · TUR YAZMAZ — dosya değiştiren araçlar kapalı, kabuk salt-okunur kapıdan
//     geçer (plan modu kapısıyla aynı sınıflandırma).
//   · KAPSAM DAR — yalnız değişen dosyalar/aralıklar bağlama girer:
//       'turn'     → son turun diff'i (ajanın kendi değişikliği)
//       'worktree' → çalışma ağacının tamamı (`git diff` + `git status`)
//       'staged'   → yalnız sahnelenmiş değişiklikler
//   · ÇIKTI YAPILI — her bulgu: dosya:satır · neden · öneri; ayrıştırıcı
//     bunu JSON'a çevirir (arayüz rozet çizebilsin).
//   · BOŞ DIFF → model ÇAĞRILMAZ ("incelecek değişiklik yok") — boş bir tur
//     için token harcanmaz.
//
// Modül dosya/ağ/Electron bilmez: git çıktısı dışarıdan metin olarak verilir.

'use strict';

const SCOPES = ['turn', 'worktree', 'staged'];

// Yazma araçları: inceleme turunda ÇALIŞMAZ.
const WRITE_TOOLS = [
  'write_file', 'edit_file', 'patch', 'multi_edit', 'apply_patch',
  'generate_image', 'diagram', 'video_project', 'video_render', 'todo',
];

// Kabuk: bu araçlar salt-okunur sınıflandırmasına girer (agent.js `mode: 'plan'`
// ile aynı `shellGate` yolunu kullanır).

// normalizeState — istemciden gelen inceleme isteğini güvenli duruma çevirir.
function normalizeState(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const scope = SCOPES.includes(String(src.scope)) ? String(src.scope) : 'worktree';
  return {
    active: src.active === true,
    scope,
    strict: src.strict === true,
    base: String(src.base || '').slice(0, 120),
  };
}

// blocksTool — bu araç inceleme turunda reddedilmeli mi.
function blocksTool(toolName) {
  const n = String(toolName || '');
  if (!n) return false;
  if (WRITE_TOOLS.includes(n)) return true;
  // MCP/eklenti araçları serbest şemalıdır: adı yazma fiili taşıyorsa kapalı.
  if (/^(mcp__|plugin__)/.test(n) && /(write|edit|create|delete|move|patch|upload|update)/i.test(n)) return true;
  return false;
}

// diffIsEmpty — kapsam metni boş mu (boş diff'te model çağrılmaz).
function diffIsEmpty(diffText) {
  const s = String(diffText || '').trim();
  if (!s) return true;
  // `git status --porcelain` çıktısı: yalnız "## dal" başlığı varsa değişiklik yok.
  const lines = s.split(/\r?\n/).filter((l) => l.trim() && !/^##/.test(l.trim()));
  return lines.length === 0;
}

// buildPrompt — inceleme turunun sistem eki + kapsam metni.
function buildPrompt({ scope, strict, stat, diff }) {
  const lines = [
    'İNCELEME MODU (salt-okunur tur).',
    'Kurallar:',
    '· Dosya DEĞİŞTİRME. Düzenleme araçları kapalı; kabuk yalnız salt-okunur komut.',
    '· Yalnız aşağıdaki kapsamı incele; kapsam dışına çıkma.',
    '· Her bulgu TEK satır: `- [P0|P1|P2|P3] dosya:satır — neden → öneri`',
    '· P0 = veri kaybı/güvenlik, P1 = hata, P2 = bakım/performans, P3 = öneri.',
    '· Bulgu yoksa tek satır yaz: "Bulgu yok".',
    `Kapsam: ${scope}`,
  ];
  if (strict) lines.push('KATI MOD: yalnız P0/P1 bildir; stil önerilerini yazma.');
  if (stat) lines.push('', 'Değişiklik özeti:', String(stat).slice(0, 4000));
  if (diff) lines.push('', 'Diff:', String(diff).slice(0, 120000));
  return lines.join('\n');
}

// parseFindings — model çıktısındaki bulguları yapılandırır.
// Katı biçim beklenmez: `- [P1] a.js:12 — neden → öneri` deseni aranır,
// eşleşmeyen satırlar YUTULMAZ (raw olarak P2 sayılır).
function parseFindings(text) {
  const s = String(text || '');
  if (!s.trim()) return [];
  if (/^\s*Bulgu yok\.?\s*$/im.test(s) && s.trim().length < 40) return [];
  const out = [];
  for (const rawLine of s.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = /^[-*]\s*\[?(P[0-3])?\]?\s*([^\s:]+)(?::(\d+))?\s*[—–-]\s*(.+)$/.exec(line);
    if (m) {
      const rest = m[4] || '';
      const [why, fix] = rest.split(/→|->/).map((x) => String(x || '').trim());
      out.push({
        severity: (m[1] || 'P2'),
        file: m[2],
        line: Number(m[3]) || 0,
        why: why.slice(0, 400),
        fix: (fix || '').slice(0, 400),
      });
      continue;
    }
    // Biçime uymayan satır: kaybolmasın (P2 + dosyasız).
    if (/^[-*]\s+/.test(line)) {
      out.push({ severity: 'P2', file: '', line: 0, why: line.replace(/^[-*]\s+/, '').slice(0, 400), fix: '' });
    }
  }
  return out.slice(0, 100);
}

// summarize — arayüz rozeti için sayılar.
function summarize(findings) {
  const list = Array.isArray(findings) ? findings : [];
  const by = { P0: 0, P1: 0, P2: 0, P3: 0 };
  for (const f of list) if (by[f.severity] != null) by[f.severity]++;
  return { total: list.length, ...by };
}

module.exports = {
  SCOPES,
  WRITE_TOOLS,
  normalizeState,
  blocksTool,
  diffIsEmpty,
  buildPrompt,
  parseFindings,
  summarize,
};
