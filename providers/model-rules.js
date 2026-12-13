// reMona — MODEL KURAL MOTORU (ANA SÜREÇ, saf katman).
//
// NEDEN: reMona bir modelin NE YAPABİLDİĞİNİ (bağlam penceresi, görsel/pdf
// girdisi, araç çağırma, düşünme seviyeleri) ya ucun kendi bildiriminden ya da
// `providers/capabilities.js` sezgisinden öğreniyordu. İkisi de yetmiyor:
// aynı model adı farklı uçlarda FARKLI yetenekle sunulabiliyor ve efor
// seviyesinin istek gövdesindeki karşılığı protokole göre değişiyor (`thinking`+
// `output_config` vs `reasoning_effort`). Bunu koda gömmek yerine veriyle ifade edilir.
//
// ÇÖZÜM: Yetenek ve gövde eşlemesi VERİ olur. Kural listesi (providers/model-rules.json)
// sırayla uygulanır; her kural model adı, protokol ve taban adres regex'iyle eşleşir;
// eşleşen `config` öncekiyle OVERLAY edilir. Efor seviyesinin gövdeye çevirisi küçük
// bir ifade dilinde (Restricted CEL) yazılır ve `map` alanında durur:
//
//   "reasoningLevel": {
//     "values": ["disabled", "low", "high", "max"],
//     "map": "reasoningLevel == \"disabled\" ? { \"thinking\": { \"type\": \"disabled\" } } : { \"thinking\": { \"type\": \"adaptive\" }, \"output_config\": { \"effort\": reasoningLevel } }"
//   }
//
// İfade dili BİLİNÇLİ OLARAK dardır: üye erişimi yok, fonksiyon çağrısı yok,
// döngü yok, atama yok. Yalnız JSON üreten ifadeler derlenir — kök ya nesne
// ya da iki dalı da nesne olan koşullu ifade olmalıdır. Sayılar JSON-güvenli
// olmak zorunda. Bu, kural dosyasını veri olarak saklanabilir kılar: derleme
// anında reddedilen bir ifade çalışma anında sürpriz üretmez.
//
// Birden çok eşleme aynı JSON yoluna yazarsa bu bir YAPILANDIRMA HATASIDIR
// (sessizce biri diğerini ezer): `applyOrderedJsonMergePatches` çakışan yolu
// ve iki seçeneğin adını söyleyerek düşer.
//
// KURAL SIRASI (ilk uygulanan önce, sonraki overlay eder):
//   model → model-api → provider-site → template-model → provider-model
// `provider-model` / `manual-provider-model` TAM eşleşmedir (providerId +
// modelId); `template-model` şablon + model; `model-api`/`provider-site`
// model regex'ine ek olarak protokol/taban adres kısıtı taşır.
'use strict';

// ------------------------------------------------------------------ hatalar ----

// İfade dilinin hatası: mesaj + kaynaktaki karakter ofseti. Ofset, kural
// dosyasını yazan kişinin hatayı `map` dizesinde bulmasını sağlar.
class RestrictedCelError extends Error {
  constructor(message, offset) {
    super(`${message} at offset ${offset}`);
    this.name = 'RestrictedCelError';
    this.offset = Number.isFinite(offset) ? offset : 0;
  }
}

// Kural/gövde eşleme hatası (çakışan JSON yolu, eksik seviye, geçersiz kök).
class ModelOptionMapError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ModelOptionMapError';
  }
}

// ------------------------------------------------------------- sözcükleme ----

const TWO_CHAR_OPERATORS = new Set(['&&', '||', '==', '!=', '<=', '>=']);
const ONE_CHAR_OPERATORS = new Set(['+', '-', '*', '/', '%', '!', '<', '>']);
const PUNCTUATION = new Set(['{', '}', '[', ']', '(', ')', ',', ':', '?', '.']);
const STRING_ESCAPES = Object.freeze({
  "'": "'",
  '"': '"',
  '\\': '\\',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
});
const NUMBER_LITERAL = /^(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/;
const IDENT_START = /[A-Za-z_]/;
const IDENT_PART = /[A-Za-z0-9_]/;
const SPACE = /\s/;
const DIGIT = /[0-9]/;

function readNumber(source, at) {
  const m = NUMBER_LITERAL.exec(source.slice(at));
  if (!m) throw new RestrictedCelError('invalid number literal', at);
  const text = m[0];
  return { kind: 'number', value: text, offset: at, end: at + text.length };
}

function readString(source, at, quote) {
  let i = at + 1;
  let out = '';
  while (i < source.length) {
    const ch = source[i];
    if (ch === quote) return { kind: 'string', value: out, offset: at, end: i + 1 };
    // Ham satır sonu yasak: kural dosyasındaki kaçış unutulmuş demektir.
    if (ch === '\n' || ch === '\r') throw new RestrictedCelError('unterminated string literal', at);
    if (ch !== '\\') {
      out += ch;
      i += 1;
      continue;
    }
    const escapeAt = i;
    i += 1;
    const seq = source[i];
    if (seq === undefined) throw new RestrictedCelError('unterminated string escape', escapeAt);
    const mapped = STRING_ESCAPES[seq];
    if (mapped !== undefined) {
      out += mapped;
      i += 1;
      continue;
    }
    if (seq === 'u') {
      const hex = source.slice(i + 1, i + 5);
      if (!/^[0-9A-Fa-f]{4}$/.test(hex)) throw new RestrictedCelError('invalid unicode escape', escapeAt);
      out += String.fromCharCode(Number.parseInt(hex, 16));
      i += 5;
      continue;
    }
    throw new RestrictedCelError(`unsupported string escape \\${seq}`, escapeAt);
  }
  throw new RestrictedCelError('unterminated string literal', at);
}

function readWhile(source, at, part) {
  let i = at;
  while (i < source.length && part.test(source[i])) i += 1;
  return i;
}

// tokenize — kaynağı simge listesine çevirir. Bilinmeyen karakter hata:
// sessizce atlamak ifadenin anlamını değiştirirdi.
function tokenize(source) {
  const tokens = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (SPACE.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const tok = readString(source, i, ch);
      tokens.push(tok);
      i = tok.end;
      continue;
    }
    if (DIGIT.test(ch)) {
      const tok = readNumber(source, i);
      tokens.push(tok);
      i = tok.end;
      continue;
    }
    if (IDENT_START.test(ch)) {
      const end = readWhile(source, i + 1, IDENT_PART);
      tokens.push({ kind: 'identifier', value: source.slice(i, end), offset: i, end });
      i = end;
      continue;
    }
    const pair = source.slice(i, i + 2);
    if (TWO_CHAR_OPERATORS.has(pair)) {
      tokens.push({ kind: 'operator', value: pair, offset: i, end: i + 2 });
      i += 2;
      continue;
    }
    if (ONE_CHAR_OPERATORS.has(ch)) {
      tokens.push({ kind: 'operator', value: ch, offset: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (PUNCTUATION.has(ch)) {
      tokens.push({ kind: 'punctuation', value: ch, offset: i, end: i + 1 });
      i += 1;
      continue;
    }
    throw new RestrictedCelError(`unsupported token ${JSON.stringify(ch)}`, i);
  }
  tokens.push({ kind: 'eof', value: '', offset: source.length, end: source.length });
  return Object.freeze(tokens);
}

// -------------------------------------------------------------- ayrıştırma ----
//
// Öncelik sırası (düşükten yükseğe):
//   koşullu (?:, sağa birleşir) → || → && → == != → < <= > >= → + - → * / % →
//   tekli (! - +) → birincil (sayı, dize, tanımlayıcı, parantez, dizi, nesne)
class Parser {
  constructor(tokens, variableName) {
    this.tokens = tokens;
    this.variableName = variableName;
    this.pos = 0;
  }

  current() {
    return this.tokens[this.pos] || this.tokens[this.tokens.length - 1];
  }

  advance() {
    const tok = this.current();
    if (tok.kind !== 'eof') this.pos += 1;
    return tok;
  }

  consume(value) {
    if (this.current().value !== value) return false;
    this.pos += 1;
    return true;
  }

  expect(value) {
    const tok = this.current();
    if (tok.value !== value) throw new RestrictedCelError(`expected ${JSON.stringify(value)}`, tok.offset);
    this.pos += 1;
    return tok;
  }

  parse() {
    const node = this.parseConditional();
    const tok = this.current();
    if (tok.kind !== 'eof') {
      if (tok.value === '.') throw new RestrictedCelError('member access is not supported', tok.offset);
      if (tok.value === '(') throw new RestrictedCelError('function calls are not supported', tok.offset);
      throw new RestrictedCelError(`unexpected token ${JSON.stringify(tok.value)}`, tok.offset);
    }
    return node;
  }

  parseConditional() {
    const condition = this.parseLogicalOr();
    if (!this.consume('?')) return condition;
    const whenTrue = this.parseConditional();
    this.expect(':');
    const whenFalse = this.parseConditional();
    return { type: 'conditional', condition, whenTrue, whenFalse, offset: condition.offset };
  }

  parseLogicalOr() {
    return this.parseBinary(() => this.parseLogicalAnd(), new Set(['||']));
  }

  parseLogicalAnd() {
    return this.parseBinary(() => this.parseEquality(), new Set(['&&']));
  }

  parseEquality() {
    return this.parseBinary(() => this.parseRelational(), new Set(['==', '!=']));
  }

  parseRelational() {
    return this.parseBinary(() => this.parseAdditive(), new Set(['<', '<=', '>', '>=']));
  }

  parseAdditive() {
    return this.parseBinary(() => this.parseMultiplicative(), new Set(['+', '-']));
  }

  parseMultiplicative() {
    return this.parseBinary(() => this.parseUnary(), new Set(['*', '/', '%']));
  }

  parseBinary(next, operators) {
    let left = next();
    while (this.current().kind === 'operator' && operators.has(this.current().value)) {
      const op = this.advance();
      left = { type: 'binary', operator: op.value, left, right: next(), offset: op.offset };
    }
    return left;
  }

  parseUnary() {
    const tok = this.current();
    if (tok.kind === 'operator' && (tok.value === '!' || tok.value === '-' || tok.value === '+')) {
      this.advance();
      return { type: 'unary', operator: tok.value, operand: this.parseUnary(), offset: tok.offset };
    }
    return this.parsePrimary();
  }

  parsePrimary() {
    const tok = this.advance();
    if (tok.kind === 'number') {
      const value = Number(tok.value);
      assertJsonNumber(value, tok.offset);
      return { type: 'literal', value, offset: tok.offset };
    }
    if (tok.kind === 'string') return { type: 'literal', value: tok.value, offset: tok.offset };
    if (tok.kind === 'identifier') {
      if (this.current().value === '(') throw new RestrictedCelError('function calls are not supported', this.current().offset);
      if (this.current().value === '.') throw new RestrictedCelError('member access is not supported', this.current().offset);
      if (tok.value === this.variableName) return { type: 'input', offset: tok.offset };
      if (tok.value === 'true' || tok.value === 'false') {
        return { type: 'literal', value: tok.value === 'true', offset: tok.offset };
      }
      if (tok.value === 'null') return { type: 'literal', value: null, offset: tok.offset };
      throw new RestrictedCelError(`unknown identifier ${JSON.stringify(tok.value)}`, tok.offset);
    }
    if (tok.value === '(') {
      const inner = this.parseConditional();
      this.expect(')');
      return inner;
    }
    if (tok.value === '[') return this.parseArray(tok.offset);
    if (tok.value === '{') return this.parseObject(tok.offset);
    throw new RestrictedCelError(`unexpected token ${JSON.stringify(tok.value)}`, tok.offset);
  }

  parseArray(offset) {
    const elements = [];
    if (!this.consume(']')) {
      do {
        elements.push(this.parseConditional());
      } while (this.consume(','));
      this.expect(']');
    }
    return { type: 'array', elements: Object.freeze(elements), offset };
  }

  parseObject(offset) {
    const entries = [];
    const seen = new Set();
    if (!this.consume('}')) {
      do {
        const key = this.advance();
        if (key.kind !== 'string') throw new RestrictedCelError('object keys must be string literals', key.offset);
        if (seen.has(key.value)) throw new RestrictedCelError(`duplicate object key ${JSON.stringify(key.value)}`, key.offset);
        seen.add(key.value);
        this.expect(':');
        entries.push({ key: key.value, value: this.parseConditional(), offset: key.offset });
      } while (this.consume(','));
      this.expect('}');
    }
    return { type: 'object', entries: Object.freeze(entries), offset };
  }
}

function parseRestrictedCel(tokens, variableName) {
  return new Parser(tokens, variableName).parse();
}

// ----------------------------------------------------------- değerlendirme ----

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function assertJsonNumber(value, offset) {
  if (!Number.isFinite(value)) throw new RestrictedCelError('numeric result is not JSON-safe', offset);
  if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
    throw new RestrictedCelError('numeric result is not JSON-safe', offset);
  }
  return value;
}

function requireBoolean(value, offset) {
  if (typeof value !== 'boolean') throw new RestrictedCelError('boolean operand required', offset);
  return value;
}

function requireNumber(value, offset) {
  if (typeof value !== 'number') throw new RestrictedCelError('numeric operand required', offset);
  return value;
}

function jsonEquals(a, b) {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => jsonEquals(x, b[i]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && jsonEquals(a[k], b[k]));
  }
  return false;
}

function freezeJson(value) {
  if (Array.isArray(value)) {
    for (const item of value) freezeJson(item);
  } else if (isPlainObject(value)) {
    for (const item of Object.values(value)) freezeJson(item);
  } else {
    return value;
  }
  return Object.freeze(value);
}

function compareOperands(a, b, operator, offset) {
  if (typeof a !== typeof b || (typeof a !== 'number' && typeof a !== 'string')) {
    throw new RestrictedCelError('comparison operands must have the same numeric or string type', offset);
  }
  let cmp;
  if (typeof a === 'number') cmp = a < b ? -1 : a > b ? 1 : 0;
  else cmp = String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
  if (operator === '<') return cmp < 0;
  if (operator === '<=') return cmp <= 0;
  if (operator === '>') return cmp > 0;
  return cmp >= 0;
}

function numericBinary(left, right, node, fn) {
  const a = requireNumber(left, node.left.offset);
  const b = requireNumber(right, node.right.offset);
  return assertJsonNumber(fn(a, b), node.offset);
}

function evaluateUnary(node, input) {
  const value = evaluateNode(node.operand, input);
  if (node.operator === '!') return !requireBoolean(value, node.offset);
  const n = requireNumber(value, node.offset);
  return assertJsonNumber(node.operator === '-' ? -n : n, node.offset);
}

function evaluateBinary(node, input) {
  const left = evaluateNode(node.left, input);
  if (node.operator === '&&') {
    return requireBoolean(left, node.left.offset) ? requireBoolean(evaluateNode(node.right, input), node.right.offset) : false;
  }
  if (node.operator === '||') {
    return requireBoolean(left, node.left.offset) ? true : requireBoolean(evaluateNode(node.right, input), node.right.offset);
  }
  const right = evaluateNode(node.right, input);
  switch (node.operator) {
    case '==': return jsonEquals(left, right);
    case '!=': return !jsonEquals(left, right);
    case '+':
      return typeof left === 'string' && typeof right === 'string'
        ? left + right
        : assertJsonNumber(requireNumber(left, node.left.offset) + requireNumber(right, node.right.offset), node.offset);
    case '-': return numericBinary(left, right, node, (a, b) => a - b);
    case '*': return numericBinary(left, right, node, (a, b) => a * b);
    case '/': return numericBinary(left, right, node, (a, b) => a / b);
    case '%': return numericBinary(left, right, node, (a, b) => a % b);
    case '<':
    case '<=':
    case '>':
    case '>=':
      return compareOperands(left, right, node.operator, node.offset);
    default:
      throw new RestrictedCelError(`unsupported operator ${node.operator}`, node.offset);
  }
}

function evaluateNode(node, input) {
  switch (node.type) {
    case 'literal':
      return node.value;
    case 'input':
      return input;
    case 'array':
      return node.elements.map((el) => evaluateNode(el, input));
    case 'object': {
      // Prototipsiz nesne: kural dosyasındaki "__proto__" anahtarı prototipi
      // değiştiremez (kural dosyası veridir, kod değil).
      const out = Object.create(null);
      for (const entry of node.entries) {
        Object.defineProperty(out, entry.key, {
          configurable: true,
          enumerable: true,
          value: evaluateNode(entry.value, input),
          writable: true,
        });
      }
      return out;
    }
    case 'unary':
      return evaluateUnary(node, input);
    case 'binary':
      return evaluateBinary(node, input);
    case 'conditional':
      return requireBoolean(evaluateNode(node.condition, input), node.condition.offset)
        ? evaluateNode(node.whenTrue, input)
        : evaluateNode(node.whenFalse, input);
    default:
      throw new RestrictedCelError(`unsupported node ${String(node.type)}`, node.offset || 0);
  }
}

// evaluateRestrictedCel — ağacı verilen girdiyle çalıştırır. Girdi JSON
// ölçeğinde olmalı (dize ya da sayı); dönen değer dondurulur.
function evaluateRestrictedCel(ast, input) {
  if (typeof input !== 'string' && typeof input !== 'number') {
    throw new RestrictedCelError('input value must be a string or number', ast.offset || 0);
  }
  if (typeof input === 'number') assertJsonNumber(input, ast.offset || 0);
  return freezeJson(evaluateNode(ast, input));
}

// --------------------------------------------------------------- derleyici ----

const AST_CACHE = new Map();
const MAP_CACHE = new Map();

function cacheKey(variableName, source) {
  return `${variableName}\u0000${source}`;
}

function parseCached(source, variableName) {
  const key = cacheKey(variableName, source);
  const hit = AST_CACHE.get(key);
  if (hit) return hit;
  const ast = parseRestrictedCel(tokenize(source), variableName);
  AST_CACHE.set(key, ast);
  return ast;
}

function assertObjectResult(ast) {
  if (ast.type === 'object') return;
  if (ast.type === 'conditional') {
    assertObjectResult(ast.whenTrue);
    assertObjectResult(ast.whenFalse);
    return;
  }
  throw new RestrictedCelError('model option map must return a JSON object', ast.offset || 0);
}

// compileOptionMap — `map` dizesini derler. Dönen nesne:
//   { source, evaluate(value) → dondurulmuş JSON nesnesi }
// Kök nesne (ya da iki dalı da nesne olan koşullu) değilse derleme düşer:
// çalışma anında fark edilen bir yazım hatası isteği bozmasın.
function compileOptionMap(source, variableName) {
  const text = String(source === undefined || source === null ? '' : source).trim();
  if (!text) throw new RestrictedCelError('expression must not be empty', 0);
  const key = cacheKey(variableName, text);
  const cached = MAP_CACHE.get(key);
  if (cached) return cached;
  const ast = parseCached(text, variableName);
  assertObjectResult(ast);
  const compiled = Object.freeze({
    source: text,
    evaluate(value) {
      const result = evaluateRestrictedCel(ast, value);
      if (!isPlainObject(result)) throw new RestrictedCelError('model option map must return a JSON object', 0);
      return result;
    },
  });
  MAP_CACHE.set(key, compiled);
  return compiled;
}

// ------------------------------------------------------- JSON birleştirme ----
//
// `mergeObject` RFC 7386 ruhunu izler ama iki farkla: nesne değerler özyinelemeli
// BİRLEŞİR (sığ değiştirme değil) ve `null` anahtarı SİLER. Kural katmanında
// "bu alanı bu uçta sustur" demenin tek yolu budur.

function isJsonObject(value) {
  return isPlainObject(value);
}

function cloneJson(value) {
  if (Array.isArray(value)) return value.map(cloneJson);
  if (!isPlainObject(value)) return value;
  const out = Object.create(null);
  for (const [k, v] of Object.entries(value)) {
    Object.defineProperty(out, k, { configurable: true, enumerable: true, value: cloneJson(v), writable: true });
  }
  return out;
}

function mergeObject(base, patch) {
  const out = cloneJson(isPlainObject(base) ? base : {});
  for (const [key, value] of Object.entries(isPlainObject(patch) ? patch : {})) {
    if (value === null) {
      delete out[key];
      continue;
    }
    if (isPlainObject(value)) {
      out[key] = mergeObject(isPlainObject(out[key]) ? out[key] : {}, value);
      continue;
    }
    out[key] = cloneJson(value);
  }
  return out;
}

function collectWrittenPaths(patch, prefix = []) {
  const paths = [];
  for (const [key, value] of Object.entries(isPlainObject(patch) ? patch : {})) {
    const path = [...prefix, key];
    if (isPlainObject(value) && Object.keys(value).length > 0) paths.push(...collectWrittenPaths(value, path));
    else paths.push(path);
  }
  return paths;
}

// pathsOverlap — iki yol aynı öneki paylaşıyorsa çakışır (biri diğerinin
// üstüne ya da altına yazıyor demektir).
function pathsOverlap(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

function formatPath(path) {
  return path.length === 0 ? '$' : `$.${path.join('.')}`;
}

// applyOrderedJsonMergePatches — sıralı yamaları uygular ve aynı JSON yoluna
// iki farklı SEÇENEĞİN yazmasını hata sayar. Sessiz ezme, "efor seviyesi
// seçildi ama gövdede iki alan birbirini götürdü" sınıfı hataların kaynağıydı.
function applyOrderedJsonMergePatches(base, ordered) {
  const written = [];
  let out = cloneJson(isPlainObject(base) ? base : {});
  for (const entry of Array.isArray(ordered) ? ordered : []) {
    if (!entry || typeof entry !== 'object') continue;
    for (const path of collectWrittenPaths(entry.patch)) {
      const clash = written.find((w) => pathsOverlap(w.path, path));
      if (clash) {
        throw new ModelOptionMapError(
          `Model option maps write conflicting JSON path ${formatPath(path)}: ${clash.option} and ${entry.option}`,
        );
      }
      written.push({ option: String(entry.option), path });
    }
    out = mergeObject(out, entry.patch);
  }
  return out;
}

// ---------------------------------------------------------- seçenek eşleme ----

// compileOptionMaps — `optionSpecs` bloğundaki `map` dizelerini derler.
// Yalnız `reasoningLevel` ve `maxOutputTokens` bilinir (reMona sözleşmesi).
// `apply` katıdır: `reasoningLevel` tanımsızsa düşer — çünkü seviye seçilmeden
// gövde şekillendirmek rastgele bir varsayılan uydurmak olurdu. `applyPartial`
// istemcinin seçmediği seçeneği atlar (reMona adaptörlerinin kullandığı yol).
function compileOptionMaps(optionSpecs) {
  const specs = isPlainObject(optionSpecs) ? optionSpecs : {};
  const reasoning = isPlainObject(specs.reasoningLevel) && typeof specs.reasoningLevel.map === 'string'
    ? compileOptionMap(specs.reasoningLevel.map, 'reasoningLevel')
    : null;
  const maxOut = isPlainObject(specs.maxOutputTokens) && typeof specs.maxOutputTokens.map === 'string'
    ? compileOptionMap(specs.maxOutputTokens.map, 'maxOutputTokens')
    : null;

  function patchesFor(values) {
    const v = isPlainObject(values) ? values : {};
    const list = [];
    if (reasoning && v.reasoningLevel !== undefined) {
      list.push({ option: 'reasoningLevel', patch: reasoning.evaluate(v.reasoningLevel) });
    }
    if (maxOut && v.maxOutputTokens !== undefined) {
      list.push({ option: 'maxOutputTokens', patch: maxOut.evaluate(v.maxOutputTokens) });
    }
    return list;
  }

  return Object.freeze({
    hasReasoningMap: Boolean(reasoning),
    hasMaxOutputTokensMap: Boolean(maxOut),
    patchesFor,
    // Katı sözleşme: reasoningLevel zorunlu.
    apply(base, values) {
      const v = isPlainObject(values) ? values : {};
      if (!reasoning) return cloneJson(isPlainObject(base) ? base : {});
      if (v.reasoningLevel === undefined) throw new ModelOptionMapError('reasoningLevel requires an effective value');
      return applyOrderedJsonMergePatches(base, patchesFor(v));
    },
    // İstemci seçmemişse o seçenek atlanır; hiç yama yoksa taban aynen döner.
    applyPartial(base, values) {
      return applyOrderedJsonMergePatches(base, patchesFor(values));
    },
  });
}

// --------------------------------------------------------------- kurallar ----

// matchesRule — model/protokol/adres alanları TAM eşleşme regex'i olarak
// okunur: desen `^(?:…)$` içine alınır, yoksa "remona-pro" deseni "remona-pro"u da
// yakalardı. Desen derlenemezse yapılandırma hatasıdır (sessizce eşleşmeme
// demek, kuralın hiç uygulanmaması gibi görünür ve arıza gizlenir).
function matchesRule(pattern, value, caseInsensitive = false) {
  const re = new RegExp(`^(?:${pattern})$`, caseInsensitive ? 'i' : '');
  return re.test(String(value === undefined || value === null ? '' : value));
}

// normalizeBaseUrl — kural yazarken sondaki eğik çizgi farkı eşleşmeyi
// kaçırmasın: sorgu/parça korunur, ondan ÖNCEKİ sondaki "/" atılır.
function normalizeBaseUrl(url) {
  try {
    const u = new URL(url);
    const tail = `${u.search}${u.hash}`;
    const full = u.toString();
    return `${(tail.length === 0 ? full : full.slice(0, -tail.length)).replace(/\/+$/, '')}${tail}`;
  } catch {
    return undefined;
  }
}

const RULE_TYPES = Object.freeze([
  'model',
  'model-api',
  'provider-site',
  'template-model',
  'provider-model',
  'manual-provider-model',
]);

const EXACT_RULE_TYPES = new Set(['provider-model', 'manual-provider-model']);

function overlayValue(current, next) {
  return next === undefined ? current : next;
}

// overlayConfig — reMona ConfigOverlay sınıf ailesinin veri karşılığı:
//   · tanımsız → önceki korunur
//   · null     → o dal susturulur (null yazılır)
//   · nesne    → özyinelemeli birleşme
//   · diğer    → değer değiştirir
function overlayConfig(current, next) {
  if (next === undefined) return current;
  if (next === null) return null;
  if (current === undefined || current === null) return cloneJson(next);
  if (isPlainObject(current) && isPlainObject(next)) {
    const out = { ...current };
    for (const [key, value] of Object.entries(next)) out[key] = overlayConfig(current[key], value);
    return out;
  }
  return cloneJson(next);
}

// ruleTypeOf — kayıtta `type` yoksa alanlarından çıkarılır. Kural dosyasını
// elle yazan biri için `type` zorunluluğu gereksiz sürtünme olurdu.
function ruleTypeOf(rule) {
  const declared = String(rule && rule.type ? rule.type : '').trim();
  if (RULE_TYPES.includes(declared)) return declared;
  if (!rule || typeof rule !== 'object') return 'model';
  if (rule.providerId !== undefined && rule.modelId !== undefined) return 'provider-model';
  if (rule.templateId !== undefined && rule.modelId !== undefined) return 'template-model';
  if (rule.baseUrlMatch !== undefined) return 'provider-site';
  if (rule.apiTypeMatch !== undefined) return 'model-api';
  return 'model';
}

function requirePattern(rule, field, index) {
  const raw = rule[field];
  if (raw === undefined) return null;
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new ModelOptionMapError(`model rule #${index} has an empty ${field}`);
  }
  try {
    // Derlenebilirliği burada kanıtla: eşleşme anında sürpriz olmasın.
    // eslint-disable-next-line no-new
    new RegExp(`^(?:${raw})$`, 'i');
    // eslint-disable-next-line no-new
    new RegExp(`^(?:${raw})$`);
  } catch {
    throw new ModelOptionMapError(`model rule #${index} has an invalid ${field} pattern: ${raw}`);
  }
  return raw;
}

// createModelRules — kural listesi → çözümleyici. Girdi DEĞİŞTİRİLMEZ.
//
// resolve(query) her çağrıda sıfırdan çalışır (kural sayısı onlarca; önbellek
// karmaşıklığına değmez) ve ETKİN config'i döner. Sorgu alanları:
//   { providerId, modelId, templateId, apiType, baseUrl }
function createModelRules(input) {
  const list = (Array.isArray(input) ? input : []).filter(isJsonObject).map((rule, index) => {
    const type = ruleTypeOf(rule);
    const config = isJsonObject(rule.config) ? rule.config : {};
    const entry = { type, config, index };
    if (EXACT_RULE_TYPES.has(type)) {
      if (typeof rule.providerId !== 'string' || typeof rule.modelId !== 'string') {
        throw new ModelOptionMapError(`model rule #${index} (${type}) needs providerId and modelId strings`);
      }
      entry.providerId = rule.providerId;
      entry.modelId = rule.modelId;
      return Object.freeze(entry);
    }
    if (type === 'template-model') {
      if (typeof rule.templateId !== 'string' || typeof rule.modelId !== 'string') {
        throw new ModelOptionMapError(`model rule #${index} (template-model) needs templateId and modelId strings`);
      }
      entry.templateId = rule.templateId;
      entry.modelId = rule.modelId;
      return Object.freeze(entry);
    }
    entry.modelMatch = requirePattern(rule, 'modelMatch', index);
    if (entry.modelMatch === null) {
      throw new ModelOptionMapError(`model rule #${index} (${type}) needs a modelMatch pattern`);
    }
    entry.apiTypeMatch = requirePattern(rule, 'apiTypeMatch', index);
    entry.baseUrlMatch = requirePattern(rule, 'baseUrlMatch', index);
    return Object.freeze(entry);
  });

  function resolve(query) {
    const q = isJsonObject(query) ? query : {};
    const modelId = q.modelId === undefined || q.modelId === null ? '' : String(q.modelId);
    const apiType = q.apiType === undefined || q.apiType === null ? null : String(q.apiType);
    const baseUrl = typeof q.baseUrl === 'string' && q.baseUrl ? normalizeBaseUrl(q.baseUrl) : undefined;
    let config = {};

    for (const rule of list) {
      if (EXACT_RULE_TYPES.has(rule.type)) {
        if (rule.providerId !== q.providerId || rule.modelId !== modelId) continue;
        // `manual-provider-model` kullanıcının elle girdiği TAM yetenek
        // bildirimidir: önceki katmanları ezmek yerine üstüne yazar. Farkı
        // yalnız denetim (toJSON) ve arayüzde görünürlüktür.
        config = overlayConfig(config, rule.config);
        continue;
      }
      if (rule.type === 'template-model') {
        if (rule.templateId !== q.templateId || rule.modelId !== modelId) continue;
        config = overlayConfig(config, rule.config);
        continue;
      }
      if (!matchesRule(rule.modelMatch, modelId, true)) continue;
      if ((rule.type === 'model-api' || rule.type === 'provider-site') && rule.apiTypeMatch !== null) {
        if (apiType === null || !matchesRule(rule.apiTypeMatch, apiType)) continue;
      }
      if (rule.type === 'provider-site' && rule.baseUrlMatch !== null) {
        if (baseUrl === undefined || !matchesRule(rule.baseUrlMatch, baseUrl)) continue;
      }
      config = overlayConfig(config, rule.config);
    }
    return config;
  }

  return Object.freeze({
    rules: () => list,
    resolve,
  });
}

// composeEffective — iki kural kümesini tek listede birleştirir: yerleşik
// kurallar önce, kullanıcı kuralları sonra (sonra gelen overlay eder).
function composeEffective(baseRules, userRules) {
  const take = (source) => {
    if (source && typeof source === 'object' && typeof source.rules === 'function') return source.rules();
    return Array.isArray(source) ? source : [];
  };
  const toRaw = (rule) => {
    const out = { type: rule.type };
    if (rule.providerId !== undefined) out.providerId = rule.providerId;
    if (rule.templateId !== undefined) out.templateId = rule.templateId;
    if (rule.modelId !== undefined) out.modelId = rule.modelId;
    if (rule.modelMatch !== undefined) out.modelMatch = rule.modelMatch;
    if (rule.apiTypeMatch !== null && rule.apiTypeMatch !== undefined) out.apiTypeMatch = rule.apiTypeMatch;
    if (rule.baseUrlMatch !== null && rule.baseUrlMatch !== undefined) out.baseUrlMatch = rule.baseUrlMatch;
    out.config = rule.config;
    return out;
  };
  return createModelRules([...take(baseRules).map(toRaw), ...take(userRules).map(toRaw)]);
}

// ------------------------------------------------------- reMona yardımcıları ----

// Protokol enum'u: gövde şekillendirme bu üç isim üzerinden yapılır.
const API_TYPES = Object.freeze(['anthropic-messages', 'openai-chat-completions', 'openai-responses']);

// apiTypeFor — sağlayıcı kaydından protokolü çıkarır. Açık alan varsa o
// kazanır; yoksa taban adres yolundan okunur (`/api/Messages` veya `/responses`).
function apiTypeFor(provider) {
  const p = isJsonObject(provider) ? provider : {};
  const explicit = String(p.apiType || p.api_type || p.protocol || p.api || '').trim().toLowerCase();
  if (explicit) {
    if (/anthropic|messages/.test(explicit)) return 'anthropic-messages';
    if (/responses/.test(explicit)) return 'openai-responses';
    if (/chat|completion|openai/.test(explicit)) return 'openai-chat-completions';
  }
  const base = String(p.baseUrl || p.base_url || p.url || '');
  if (/\/api\/anthropic(\/|$)|\/anthropic(\/|$)/i.test(base)) return 'anthropic-messages';
  if (/\/responses(\/|$)/i.test(base)) return 'openai-responses';
  return 'openai-chat-completions';
}

// queryFor — sağlayıcı + model → resolve() sorgusu.
function queryFor(provider, modelId, extra) {
  const p = isJsonObject(provider) ? provider : {};
  return {
    providerId: p.id !== undefined ? String(p.id) : undefined,
    modelId: modelId === undefined || modelId === null ? '' : String(modelId),
    apiType: apiTypeFor(p),
    baseUrl: typeof p.baseUrl === 'string' ? p.baseUrl : undefined,
    templateId: p.templateId !== undefined ? String(p.templateId) : undefined,
    ...(isJsonObject(extra) ? extra : {}),
  };
}

let DEFAULT_RULES = null;
let DEFAULT_RULES_LOADED = false;

// defaultRules — providers/model-rules.json'dan gelen yerleşik kural kümesi.
// Dosya bozuksa/eksikse motor BOŞ kural kümesine düşer: kural dosyası bir
// iyileştirmedir, uygulamanın açılmasının önkoşulu değildir.
function defaultRules() {
  if (DEFAULT_RULES_LOADED) return DEFAULT_RULES;
  DEFAULT_RULES_LOADED = true;
  try {
    // eslint-disable-next-line global-require
    const data = require('./model-rules.json');
    DEFAULT_RULES = createModelRules(data && Array.isArray(data.rules) ? data.rules : []);
  } catch {
    DEFAULT_RULES = createModelRules([]);
  }
  return DEFAULT_RULES;
}

// ── kullanıcı katmanı (reMona: user model rules + manual-provider-model) ────
//
// Katman sırası: yerleşik → kullanıcı (arayüzden türetilen + dosya). Sondaki
// overlay eder (reMona `applyOrderedJsonMergePatches`). Kullanıcı katmanı
// KURULMAMIŞSA davranış Faz 0 ile birebir aynıdır: yalnız yerleşik kurallar.
let USER_RULES = null;
let USER_META = { derived: 0, file: 0, rejected: 0 };
let EFFECTIVE = null;

// setUserRules — kullanıcı katmanını kurar. Her kural TEK BAŞINA doğrulanır:
// bozuk bir kural katmanın tamamını düşürmez (kural bir iyileştirmedir,
// uygulamanın açılmasının önkoşulu değil). Dönen sayaçlar arayüz/günlük içindir.
function setUserRules(list, meta) {
  const raw = Array.isArray(list) ? list : [];
  const accepted = [];
  for (const rule of raw) {
    try {
      createModelRules([rule]);
      accepted.push(rule);
    } catch { /* bozuk kural yok sayılır; sayısı aşağıda raporlanır */ }
  }
  USER_RULES = accepted.length ? createModelRules(accepted) : null;
  USER_META = {
    derived: Number(meta && meta.derived) || 0,
    file: Number(meta && meta.file) || 0,
    rejected: raw.length - accepted.length,
  };
  EFFECTIVE = null;
  return { builtin: defaultRules().rules().length, user: accepted.length, rejected: USER_META.rejected };
}

function userRules() {
  return USER_RULES;
}

function userRuleMeta() {
  return { ...USER_META };
}

// effectiveRules — yerleşik + kullanıcı katmanının birleşimi (tembel önbellek).
function effectiveRules() {
  if (!EFFECTIVE) EFFECTIVE = buildEffective();
  return EFFECTIVE;
}

function buildEffective() {
  if (!USER_RULES || !USER_RULES.rules().length) return defaultRules();
  return composeEffective(defaultRules(), USER_RULES);
}

// resolveModelSpec — ETKİN kurallarla config'i çözer (kullanıcı katmanı dahil).
function resolveModelSpec(provider, modelId) {
  return effectiveRules().resolve(queryFor(provider, modelId));
}

// effortValues — kuralın ilan ettiği düşünme seviyeleri (küçük harf, tekrarsız).
function effortValues(spec) {
  const values = spec && isJsonObject(spec.optionSpecs) && isJsonObject(spec.optionSpecs.reasoningLevel)
    ? spec.optionSpecs.reasoningLevel.values
    : null;
  if (!Array.isArray(values)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of values) {
    const level = String(raw === undefined || raw === null ? '' : raw).trim().toLowerCase().slice(0, 24);
    if (!level || seen.has(level)) continue;
    seen.add(level);
    out.push(level);
    if (out.length >= 12) break;
  }
  return out;
}

// effortMeta — gateway'ın beklediği {supported, levels} nesnesi. Kural seviye
// ilan etmiyorsa null döner: "meta yok → istemci karar vermez" sözleşmesi
// korunur (bkz. providers/capabilities.js başlığı).
function effortMeta(spec) {
  const levels = effortValues(spec);
  if (!levels.length) return null;
  return { supported: true, levels };
}

// contextWindow — kuraldan bağlam penceresi (token). Makul aralık dışındaki
// değer yok sayılır (bozuk veri göstergesi, gateway'daki modelCtx ile aynı eşik).
function contextWindow(spec) {
  const props = spec && isJsonObject(spec.properties) ? spec.properties : null;
  const n = Number(props && props.contextWindow);
  return Number.isFinite(n) && n >= 1024 && n <= 1e9 ? Math.round(n) : 0;
}

// capabilitiesFor — kuraldan reMona'nın kanonik yetenek nesnesi. Üç durumlu
// bayraklar korunur: alan yoksa null (uç yayınlamıyor → istemci karar vermez).
function capabilitiesFor(spec) {
  const props = spec && isJsonObject(spec.properties) ? spec.properties : {};
  const input = isJsonObject(props.inputFormat) ? props.inputFormat : {};
  const tri = (v) => (typeof v === 'boolean' ? v : null);
  return {
    tools: tri(props.supportsToolCall),
    vision: tri(input.supportsImage),
    pdf: tri(input.supportsPdf),
    video: tri(input.supportsVideo),
    audio: tri(input.supportsAudio),
    structuredOutput: tri(props.supportsJsonSchemaOutput),
    nativeWebSearch: tri(props.supportsNativeWebSearch),
    midConversationSystem: tri(props.supportsMidConversationSystem),
    reasoning: Array.isArray(effortValues(spec)) && effortValues(spec).length > 0,
    context: contextWindow(spec) || null,
    maxOutputTokens: maxOutputTokensOf(spec),
  };
}

function maxOutputTokensOf(spec) {
  const specs = spec && isJsonObject(spec.optionSpecs) ? spec.optionSpecs : null;
  const max = Number(specs && isJsonObject(specs.maxOutputTokens) ? specs.maxOutputTokens.max : NaN);
  return Number.isFinite(max) && max > 0 ? Math.round(max) : null;
}

// shapeRequest — kuralın `map` bildirimlerini taban gövdeye uygular.
// Dönen nesne yeni bir gövdedir (girdi değiştirilmez). Seçenek verilmediyse
// o yama atlanır; hiç yama yoksa taban kopyası döner.
function shapeRequest(spec, base, values) {
  const specs = spec && isJsonObject(spec.optionSpecs) ? spec.optionSpecs : null;
  if (!specs) return cloneJson(isJsonObject(base) ? base : {});
  return compileOptionMaps(specs).applyPartial(base, values);
}

// effortPatch — yalnız efor seviyesinin gövde karşılığı (adaptörlerin tek
// ihtiyacı bu). Kural eşlemesi yoksa null: çağıran kendi eski yolunu korur.
function effortPatch(spec, reasoningLevel) {
  const specs = spec && isJsonObject(spec.optionSpecs) ? spec.optionSpecs : null;
  const reasoning = specs && isJsonObject(specs.reasoningLevel) ? specs.reasoningLevel : null;
  if (!reasoning || typeof reasoning.map !== 'string') return null;
  const compiled = compileOptionMap(reasoning.map, 'reasoningLevel');
  return compiled.evaluate(reasoningLevel);
}

// effortFor — sağlayıcı + model + seviye → gövde yaması (tek çağrı).
// Kural yoksa null. Hata (bozuk `map`) yukarı fırlar: sessiz yutma, eforun
// hiç gönderilmemesi gibi görünür ve arıza gizlenir.
function effortFor(provider, modelId, reasoningLevel) {
  if (reasoningLevel === undefined || reasoningLevel === null || reasoningLevel === '') return null;
  const spec = resolveModelSpec(provider, modelId);
  return effortPatch(spec, reasoningLevel);
}

// effortForDeclared — YALNIZ kuralın ilan ettiği seviyeler için yama üretir.
//
// Neden ayrı: model-api kuralı (Messages-messages → thinking) TÜM modelleri
// eşler. Ama düşünmeyi desteklemeyen bir modele thinking göndermek 400
// demektir (ajan 3.5 ölçümü). Model düzeyi bir kural seviye İLAN ETMEDİYSE
// efor gönderilmez; ilan ettiyse yalnız listedeki seviye gönderilir. Bu,
// renderer'ın `effectiveEffort` süzgecinin sunucu tarafı eşidir.
function effortForDeclared(provider, modelId, level) {
  const text = String(level === undefined || level === null ? '' : level).trim().toLowerCase();
  if (!text) return null;
  const spec = resolveModelSpec(provider, modelId);
  const levels = effortValues(spec);
  if (!levels.length || !levels.includes(text)) return null;
  return effortPatch(spec, text);
}

module.exports = {
  RestrictedCelError,
  ModelOptionMapError,
  API_TYPES,
  RULE_TYPES,
  tokenize,
  parseRestrictedCel,
  evaluateRestrictedCel,
  compileOptionMap,
  compileOptionMaps,
  applyOrderedJsonMergePatches,
  collectWrittenPaths,
  pathsOverlap,
  formatPath,
  mergeObject,
  cloneJson,
  isJsonObject,
  matchesRule,
  normalizeBaseUrl,
  overlayConfig,
  createModelRules,
  composeEffective,
  apiTypeFor,
  queryFor,
  defaultRules,
  setUserRules,
  userRules,
  userRuleMeta,
  effectiveRules,
  resolveModelSpec,
  effortValues,
  effortMeta,
  contextWindow,
  maxOutputTokensOf,
  capabilitiesFor,
  shapeRequest,
  effortPatch,
  effortFor,
  effortForDeclared,
};
