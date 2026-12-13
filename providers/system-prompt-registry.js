// Kaynak: MIT — istem bölümü kayıt defteri
//
// PROMPT BÖLÜM KAYDI (C3) — adlandırılmış, sıralı bölüm kayıt defteri.
//
// Neden: sistem istemi tek bir fonksiyonda uçtan uca kuruluyordu; bir eklenti
// ya da deneysel özellik isteme bölüm eklemek istediğinde ya o fonksiyonu
// değiştirmek (çakışma) ya da metni dışarıdan yamamak (sessiz bozulma)
// gerekiyordu. Bölümler ADLI ve SIRALI kayıtlardır: aynı ad+konum iki kez
// kaydedilirse AÇIK hata verir, kapsam gölgelemesi çekirdek bölümü silmeden
// değiştirmeye izin verir.
//
// Sözleşme:
//   bölüm = { name: string, order: number, text: string | (ctx) => string, complete?: boolean }
//     · name  — bölüm kimliği; aynı kapsamda benzersiz olmalı (çakışma = hata)
//     · order — küçük önce; eşitlikte `name` sözlük sırası (deterministik)
//     · text  — metin ya da ctx alan üretici; boş metin `complete` değilse atlanır
//     · complete — true ise boş bölüm de basılır
//   render(ctx, {scope}) — etkin bölümleri (kök + kapsam gölgelemesi) tek metne indirir
//
// BAYT-PARİTE NOTU: bölümler burada KENDİ ayraçlarını taşır ve birleştirici boş dizedir.
// Gerekçe: `buildSystemPrompt` çıktısı mevcut istemlerle BAYT-AYNI kalmalı.
// `separator` seçeneğiyle isteyen çağıran ayraç verebilir.
'use strict';

const ROOT_SCOPE = 'root';

// Sıra bantları: statik bölümler ÖNCE (cache öneki), dinamikler SONRA (K3).
const ORDER = Object.freeze({
  PERSONA: 100,
  SHELL: 200,
  TOOL_CONTRACT: 300,
  AGENTS: 1000,
  SKILLS: 1100,
  MEMORY: 1200,
  MCP: 1300,
  PLUGIN: 1400,
  PERSONA_TAIL: 2000,
  // Eklenti/deneysel bölümler bu bandın üstünde ya da altında kendi order'ını
  // seçer; çekirdek bantlarıyla çakışırsa kayıt AÇIK hata verir (bilinçli).
  EXTENSION_MIN: 3000,
});

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

function normalizeSection(section) {
  if (!section || typeof section !== 'object') {
    throw fail('PROMPT_SECTION_INVALID', 'prompt bölümü nesne olmalı (name, order, text)');
  }
  const name = typeof section.name === 'string' ? section.name.trim() : '';
  if (!name) throw fail('PROMPT_SECTION_INVALID', 'prompt bölümü adı boş olamaz');
  if (!Number.isFinite(Number(section.order))) {
    throw fail('PROMPT_SECTION_INVALID', `"${name}": order sonlu bir sayı olmalı`);
  }
  const text = section.text;
  if (typeof text !== 'string' && typeof text !== 'function') {
    throw fail('PROMPT_SECTION_INVALID', `"${name}": text dize ya da üretici fonksiyon olmalı`);
  }
  return {
    name,
    order: Number(section.order),
    text,
    complete: section.complete === true,
  };
}

function compareSections(a, b) {
  if (a.order !== b.order) return a.order - b.order;
  return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
}

function createRegistry(opts = {}) {
  const separator = opts.separator === undefined ? '' : String(opts.separator);
  // scope → Map(name → section)
  const scopes = new Map();

  function bucket(scope) {
    const key = String(scope || ROOT_SCOPE);
    let map = scopes.get(key);
    if (!map) { map = new Map(); scopes.set(key, map); }
    return map;
  }

  // register — aynı KAPSAMDA aynı ad iki kez kaydedilemez: iki bölümün aynı
  // kimlikle yarışması sessiz bozulmadır.
  function register(section, scope = ROOT_SCOPE) {
    const normalized = normalizeSection(section);
    const key = String(scope || ROOT_SCOPE);
    const map = bucket(key);
    const existing = map.get(normalized.name);
    if (existing) {
      throw fail('PROMPT_SECTION_DUPLICATE',
        `prompt bölümü çakışması: "${normalized.name}" zaten ${key} kapsamında kayıtlı ` +
        `(order ${existing.order}); aynı adla ikinci kayıt reddedildi`);
    }
    map.set(normalized.name, normalized);
    return normalized;
  }

  function unregister(name, scope = ROOT_SCOPE) {
    const map = scopes.get(String(scope || ROOT_SCOPE));
    if (!map) return false;
    return map.delete(String(name));
  }

  // sections — kök bölümler + kapsam bölümleri; aynı AD kapsamda gölgelenir
  // (kök kaydı SİLİNMEZ; başka kapsamlar onu görmeye devam eder).
  function sections(scope = ROOT_SCOPE) {
    const key = String(scope || ROOT_SCOPE);
    const merged = new Map(scopes.get(ROOT_SCOPE) || new Map());
    if (key !== ROOT_SCOPE) {
      const own = scopes.get(key);
      if (own) for (const [name, section] of own) merged.set(name, section);
    }
    return [...merged.values()].sort(compareSections);
  }

  // render — etkin bölümleri sırayla birleştirir; boş bölüm `complete` değilse
  // atlanır (çağıranın metni kendi ayraçlarını taşır; separator varsayılan '').
  function render(ctx = {}, renderOpts = {}) {
    const scope = renderOpts.scope === undefined ? ROOT_SCOPE : renderOpts.scope;
    const parts = [];
    for (const section of sections(scope)) {
      let value;
      try {
        value = typeof section.text === 'function' ? section.text(ctx) : section.text;
      } catch (e) {
        throw fail('PROMPT_SECTION_TEXT_FAILED',
          `"${section.name}" bölüm metni üretilemedi: ${String((e && e.message) || e)}`);
      }
      const text = value == null ? '' : String(value);
      if (!text && !section.complete) continue;
      parts.push(text);
    }
    return parts.join(separator);
  }

  function has(name, scope = ROOT_SCOPE) {
    return sections(scope).some((s) => s.name === String(name));
  }

  return {
    register,
    unregister,
    sections,
    render,
    has,
    scopes: () => [...scopes.keys()],
    size: (scope = ROOT_SCOPE) => sections(scope).length,
    ORDER,
    ROOT_SCOPE,
  };
}

module.exports = { createRegistry, ORDER, ROOT_SCOPE };
