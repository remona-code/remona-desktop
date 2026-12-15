#!/usr/bin/env node
// reMona — sembol/test bağı sıralaması denetimi (D11, ağsız, Electron'suz).
//
// KAPSAM:
//   1) 40 bilinen soru: deterministik sentetik depoda sembol → doğru test veya
//      tüketici dosyası + satırı. Doğru dosya ilk beş sonuçta ≥ %85 (34/40).
//   2) Her öneri dosya + 1 tabanlı satır taşır; satır gerçek dosyada var olan
//      bir satırdır.
//   3) Bağ sınıfları: doğrudan import/require, yeniden dışa aktarım zinciri
//      (1/2 kademe), takma ad, ad alanı, aynı adlı semboller, iki düzey uzak
//      test, varsayılan dışa aktarım, Python, ad eşleşmesi, tüketici.
//   4) Determinizm; nesil (generation) kapısı: eski nesil REDDEDİLİR.
//   5) Bilinmeyen sembol, boş indeks, boş sorgu.
//   6) D10 applyBatch sonrası yeni bağlar görünür; silinen dosyanın bağı yok.
//   7) Enjekte edilebilir indeks (fs olmadan düz nesne) ve yardımcı çözümleme.
//   8) Ağsız: modül yalnız fs/path kullanır; http/fetch/child_process yok.
//
// NEGATİF TESTLER: satırsız öneri üreten, eski nesli kabul eden, silinen
// dosyayı döndüren, bilinmeyen sembole bağ uyduran ya da aynı girdide farklı
// sıralama üreten uygulama bu kapıyı DÜŞÜRÜR.
//
// Kullanım: node tools/symbollinks-check.mjs

'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const RM = require(path.join(appDir, 'providers', 'repo-map.js'));
const SL = require(path.join(appDir, 'providers', 'symbol-links.js'));

const results = [];
const check = (name, cond, detail) => results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
const now = () => performance.now();
const round = (n) => Math.round(n * 100) / 100;
const started = now();

// ── sentetik depo (deterministik; geçici klasörde yazılır) ─────────────────
//
// Dosyalar satır dizisidir: satır numarası = dizin + 1. Soruların "bilinen
// doğru satırı" `marker` ile işaretlenir; denetim marker'ın dosyada TEK
// geçtiğini doğrular. Böylece beklenen satır, sıralama kodundan bağımsızdır.
const FILES = {
  // — kaynaklar —
  'src/parser/parse-command.js': [
    'function parseCommand(input) {',
    '  return String(input).trim();',
    '}',
    'module.exports = { parseCommand };',
  ],
  'src/parser/tokenize.js': [
    'function tokenizeInput(text) {',
    '  return String(text).split(/\\s+/);',
    '}',
    'module.exports = { tokenizeInput };',
  ],
  'src/parser/parse-value.js': [
    'function parseValue(raw) {',
    '  return Number(raw);',
    '}',
    'module.exports = { parseValue };',
  ],
  'src/parser/legacy-parser.js': [
    "export { parseCommand as runCommand } from './parse-command';",
  ],
  'src/widgets/parse-value.js': [
    'function parseValue(node) {',
    '  return node.value;',
    '}',
    'module.exports = { parseValue };',
  ],
  'src/widgets/button.js': [
    'function renderButton(label) {',
    "  return '<button>' + label + '</button>';",
    '}',
    'class Button {',
    '  constructor(label) {',
    '    this.label = label;',
    '  }',
    '}',
    'module.exports = { renderButton, Button };',
  ],
  'src/legacy/button.js': [
    'class Button {',
    '  constructor(id) {',
    '    this.id = id;',
    '  }',
    '}',
    'module.exports = { Button };',
  ],
  'src/format/format-date.js': [
    'function formatDate(date) {',
    '  return new Date(date).toISOString().slice(0, 10);',
    '}',
    'module.exports = { formatDate };',
  ],
  'src/legacy/format-date.js': [
    'function formatDate(value) {',
    '  return String(value).slice(0, 10);',
    '}',
    'module.exports = { formatDate };',
  ],
  'src/format/date-utils.js': [
    'function startOfDay(date) {',
    '  return new Date(date).toISOString().slice(0, 10);',
    '}',
    'function formatIso(date) {',
    '  return new Date(date).toISOString();',
    '}',
    'module.exports = { startOfDay, formatIso };',
  ],
  'src/format/index.js': [
    "export { formatDate } from './format-date';",
  ],
  'src/legacy/old-run.js': [
    'function legacyRun(args) {',
    "  return args.join(' ');",
    '}',
    'module.exports = { legacyRun };',
  ],
  'src/util/strings.js': [
    'function splitWords(text) {',
    "  return String(text).split(' ');",
    '}',
    'function camelCase(text) {',
    "  return splitWords(text).join('');",
    '}',
    'function normalizeInput(text) {',
    '  return String(text).trim();',
    '}',
    'module.exports = { splitWords, camelCase, normalizeInput };',
  ],
  'src/util/math.js': [
    'function addNumbers(a, b) {',
    '  return a + b;',
    '}',
    'function parseNumber(raw) {',
    '  return Number(raw);',
    '}',
    'module.exports = { addNumbers, parseNumber };',
  ],
  'src/util/barrel.js': [
    "export { splitWords, camelCase, normalizeInput } from './strings';",
    "export { addNumbers, parseNumber } from './math';",
  ],
  'src/index.js': [
    "export { parseNumber, addNumbers } from './util/barrel';",
    "export { Engine } from './engine';",
    "export { formatDate } from './format/index';",
  ],
  'src/engine/engine.js': [
    'class Engine {',
    '  start() {',
    "    return 'on';",
    '  }',
    '}',
    'module.exports = { Engine };',
  ],
  'src/engine/engine-barrel.js': [
    "export { Engine } from './engine';",
  ],
  'src/engine/index.js': [
    "export { Engine } from './engine-barrel';",
  ],
  'src/api/client.js': [
    'function createApiClient(base) {',
    '  return { base };',
    '}',
    'module.exports = { createApiClient };',
  ],
  'src/api/client-barrel.js': [
    "export { createApiClient } from './client';",
  ],
  'src/api/index.js': [
    "export { createApiClient } from './client-barrel';",
  ],
  'src/metrics/text-measurer.js': [
    'export default class TextMeasurer {',
    '  measure(text) {',
    '    return String(text).length;',
    '  }',
    '}',
  ],
  'src/time/timer.js': [
    'export default function Timer() {',
    '  this.started = 0;',
    '}',
  ],
  'src/security/hash.js': [
    'function hashPassword(pw) {',
    "  return 'h:' + pw;",
    '}',
    'module.exports = { hashPassword };',
  ],
  'src/config/load-config.js': [
    'function loadConfig(env) {',
    '  return { env };',
    '}',
    'module.exports = { loadConfig };',
  ],
  'src/money/format-money.js': [
    'function formatMoney(cents) {',
    "  return '$' + cents;",
    '}',
    'module.exports = { formatMoney };',
  ],
  'src/routing/slugify.js': [
    'function slugify(text) {',
    '  return String(text).toLowerCase();',
    '}',
    'module.exports = { slugify };',
  ],

  // — tüketiciler (test değil) ve gürültü —
  'consumers/login.js': [
    "const { hashPassword } = require('../src/security/hash');",
    "hashPassword('x');",
  ],
  'consumers/boot.js': [
    "const { loadConfig } = require('../src/config/load-config');",
    "loadConfig('dev');",
  ],
  'consumers/receipt.js': [
    "const { formatMoney } = require('../src/money/format-money');",
    'formatMoney(1999);',
  ],
  'consumers/router.js': [
    "const { slugify } = require('../src/routing/slugify');",
    "slugify('Hello World');",
  ],
  'consumers/app.js': [
    "const { parseCommand } = require('../src/parser/parse-command');",
    "parseCommand(' u ');",
  ],
  'docs/format-notes.md': [
    '# Biçim notları',
    '',
    'formatDate günü ISO biçiminde döndürür.',
    'Ayrıntı için testlere bakın.',
  ],
  'docs/engine-notes.md': [
    '# Motor notları',
    '',
    'Engine sınıfı başlatılır ve durdurulur.',
  ],
  'docs/parser-notes.md': [
    '# Ayrıştırıcı notları',
    '',
    'parseCommand girdiyi temizler.',
  ],

  // — JS testleri —
  'tests/parser/parse-command.test.js': [
    "const { parseCommand } = require('../../src/parser/parse-command');",
    "test('temizler', () => {",
    "  expect(parseCommand(' x ')).toBe('x');",
    '});',
  ],
  'tests/parser/tokenize.test.js': [
    "const { tokenizeInput } = require('../../src/parser/tokenize');",
    "test('böler', () => {",
    "  expect(tokenizeInput('a b')).toEqual(['a', 'b']);",
    '});',
  ],
  'tests/parser/parse-value.test.js': [
    "const { parseValue } = require('../../src/parser/parse-value');",
    "test('sayı', () => {",
    "  expect(parseValue('2')).toBe(2);",
    '});',
  ],
  'tests/parser/parse-command-alias.test.js': [
    "const { parseCommand: runParser } = require('../../src/parser/parse-command');",
    "test('takma', () => {",
    "  expect(runParser(' z ')).toBe('z');",
    '});',
  ],
  'tests/parser/legacy-parser.test.js': [
    "const { runCommand } = require('../../src/parser/legacy-parser');",
    "test('yeniden ad', () => {",
    "  expect(runCommand(' q ')).toBe('q');",
    '});',
  ],
  'tests/parser/namespace.test.js': [
    "const parser = require('../../src/parser/parse-command');",
    "test('ad alanı', () => {",
    "  expect(parser.parseCommand(' n ')).toBe('n');",
    '});',
  ],
  'tests/widgets/parse-value.test.js': [
    "const { parseValue } = require('../../src/widgets/parse-value');",
    "test('düğüm değeri', () => {",
    '  expect(parseValue({ value: 3 })).toBe(3);',
    '});',
  ],
  'tests/widgets/button.test.js': [
    "const { renderButton, Button } = require('../../src/widgets/button');",
    "test('çizer', () => {",
    "  expect(renderButton('x')).toContain('button');",
    "  const button = new Button('y');",
    "  expect(button.label).toBe('y');",
    '});',
  ],
  'tests/legacy/button.test.js': [
    "const { Button } = require('../../src/legacy/button');",
    "test('eski düğme', () => {",
    "  const legacyButton = new Button('a');",
    "  expect(legacyButton.id).toBe('a');",
    '});',
  ],
  'tests/format/format-date.test.js': [
    "const { formatDate } = require('../../src/format/format-date');",
    "test('biçimler', () => {",
    "  expect(formatDate('2026-01-02')).toBe('2026-01-02');",
    '});',
  ],
  'tests/format/date-utils.test.js': [
    "const { startOfDay } = require('../../src/format/date-utils');",
    "test('gün başı', () => {",
    "  expect(startOfDay('2026-01-02')).toBe('2026-01-02');",
    '});',
  ],
  'tests/format/format-date-alias.test.js': [
    "const { formatDate: fmt } = require('../../src/format/format-date');",
    "test('takma biçim', () => {",
    "  expect(fmt('2026-02-03')).toBe('2026-02-03');",
    '});',
  ],
  'tests/format/day-alias.test.js': [
    "const { startOfDay: beginDay } = require('../../src/format/date-utils');",
    "test('takma gün', () => {",
    "  expect(beginDay('2026-03-04')).toBe('2026-03-04');",
    '});',
  ],
  'tests/format/root.test.js': [
    "const { formatDate } = require('../../src');",
    "test('kök biçim', () => {",
    "  expect(formatDate('2026-04-05')).toBe('2026-04-05');",
    '});',
  ],
  'tests/legacy/format-date.test.js': [
    "const { formatDate } = require('../../src/legacy/format-date');",
    "test('eski biçim', () => {",
    "  expect(formatDate('20260102')).toBe('20260102');",
    '});',
  ],
  'tests/util/strings.test.js': [
    "const { splitWords, camelCase } = require('../../src/util/strings');",
    "test('böler', () => {",
    "  expect(splitWords('a b')).toEqual(['a', 'b']);",
    "  expect(camelCase('a b')).toBe('ab');",
    '});',
  ],
  'tests/util/math.test.js': [
    "const { addNumbers, parseNumber } = require('../../src/util/math');",
    "test('toplar', () => {",
    '  expect(addNumbers(1, 2)).toBe(3);',
    "  expect(parseNumber('4')).toBe(4);",
    '});',
  ],
  'tests/util/barrel.test.js': [
    "const { normalizeInput, parseNumber } = require('../../src/util/barrel');",
    "test('varil', () => {",
    "  expect(normalizeInput(' x ')).toBe('x');",
    "  expect(parseNumber('5')).toBe(5);",
    '});',
  ],
  'tests/util/index.test.js': [
    "const { parseNumber } = require('../../src');",
    "test('kök varil', () => {",
    "  expect(parseNumber('6')).toBe(6);",
    '});',
  ],
  'tests/util/camel-alias.test.js': [
    "const { camelCase: toCamel } = require('../../src/util/strings');",
    "test('takma camel', () => {",
    "  expect(toCamel('a b')).toBe('ab');",
    '});',
  ],
  'tests/engine/engine.test.js': [
    "const { Engine } = require('../../src/engine/engine-barrel');",
    "test('başlar', () => {",
    '  const engine = new Engine();',
    "  expect(engine.start()).toBe('on');",
    '});',
  ],
  'tests/engine/engine-deep.test.js': [
    "const { Engine } = require('../../src/engine');",
    "test('derin', () => {",
    '  const deepEngine = new Engine();',
    "  expect(deepEngine.start()).toBe('on');",
    '});',
  ],
  'tests/api/client.test.js': [
    "const { createApiClient } = require('../../src/api/client-barrel');",
    "test('istemci', () => {",
    "  const client = createApiClient('/v1');",
    "  expect(client.base).toBe('/v1');",
    '});',
  ],
  'tests/api/client-deep.test.js': [
    "const { createApiClient } = require('../../src/api');",
    "test('derin istemci', () => {",
    "  const deepClient = createApiClient('/v2');",
    "  expect(deepClient.base).toBe('/v2');",
    '});',
  ],
  'tests/api/namespace.test.js': [
    "const api = require('../../src/api/client');",
    "test('api ad alanı', () => {",
    "  expect(api.createApiClient('/v4').base).toBe('/v4');",
    '});',
  ],
  'tests/metrics/text-measurer.test.js': [
    "import TextMeasurer from '../../src/metrics/text-measurer';",
    "test('ölçer', () => {",
    '  const measurer = new TextMeasurer();',
    "  expect(measurer.measure('abc')).toBe(3);",
    '});',
  ],
  'tests/time/timer.test.js': [
    "import Timer from '../../src/time/timer';",
    "test('zamanlayıcı', () => {",
    '  const timer = new Timer();',
    '  expect(timer.started).toBe(0);',
    '});',
  ],
  'tests/security/hash.test.js': [
    "const { hashPassword } = require('../../src/security/hash');",
    "test('hash', () => {",
    "  expect(hashPassword('a')).toBe('h:a');",
    '});',
  ],
  'tests/config/load-config.test.js': [
    "const { loadConfig } = require('../../src/config/load-config');",
    "test('yükler', () => {",
    "  expect(loadConfig('dev').env).toBe('dev');",
    '});',
  ],
  'tests/deep/unit/parser/parse-command.deep.test.js': [
    "const { parseCommand } = require('../../../../src/parser/parse-command');",
    "test('derin ayrıştır', () => {",
    "  expect(parseCommand(' d ')).toBe('d');",
    '});',
  ],
  'tests/deep/unit/math/math.deep.test.js': [
    "const { addNumbers } = require('../../../../src/util/math');",
    "test('derin toplam', () => {",
    '  expect(addNumbers(2, 3)).toBe(5);',
    '});',
  ],
  'tests/deep/ui/button/button.deep.test.js': [
    "const { renderButton } = require('../../../../src/widgets/button');",
    "test('derin düğme', () => {",
    "  expect(renderButton('z')).toContain('z');",
    '});',
  ],
  'tests/deep/api/client.deep.test.js': [
    "const { createApiClient } = require('../../../src/api/client');",
    "test('derin api', () => {",
    "  const deep = createApiClient('/v3');",
    "  expect(deep.base).toBe('/v3');",
    '});',
  ],
  'tests/generated/legacy-run.generated.test.js': [
    "const suite = loadGeneratedSuite('legacy-run');",
    'suite();',
  ],

  // — Python —
  'py/pkg/parser.py': [
    'def parse_command(line):',
    '    return line.strip()',
    '',
    'def normalize_text(text):',
    '    return text.strip()',
  ],
  'py/pkg/models.py': [
    'class Token:',
    '    def __init__(self, value):',
    '        self.value = value',
  ],
  'py/pkg/__init__.py': [
    'from .parser import parse_command',
  ],
  'py/app.py': [
    'from pkg.parser import normalize_text',
    'from pkg.models import Token',
    '',
    "print(normalize_text(' x '))",
    "print(Token('y'))",
  ],
  'py/tests/test_parser.py': [
    'from pkg.parser import parse_command',
    '',
    'def test_parse():',
    "    assert parse_command(' a ') == 'a'",
  ],
  'py/tests/test_models.py': [
    'from pkg.models import Token',
    '',
    'def test_token():',
    "    token = Token('x')",
    "    assert token.value == 'x'",
  ],
  'py/tests/test_package.py': [
    'from pkg import parse_command',
    '',
    'def test_package():',
    "    assert parse_command(' b ') == 'b'",
  ],
};

// 40 bilinen soru. `marker`, beklenen dosyadaki doğru satırın TEK işaretidir.
const QUESTIONS = [
  { symbol: 'parseCommand', file: 'tests/parser/parse-command.test.js', marker: "expect(parseCommand(' x '))", cls: 'doğrudan' },
  { symbol: 'tokenizeInput', file: 'tests/parser/tokenize.test.js', marker: "expect(tokenizeInput('a b'))", cls: 'doğrudan' },
  { symbol: 'camelCase', file: 'tests/util/strings.test.js', marker: "expect(camelCase('a b'))", cls: 'doğrudan' },
  { symbol: 'addNumbers', file: 'tests/util/math.test.js', marker: 'expect(addNumbers(1, 2))', cls: 'doğrudan' },
  { symbol: 'startOfDay', file: 'tests/format/date-utils.test.js', marker: "expect(startOfDay('2026-01-02'))", cls: 'doğrudan' },
  { symbol: 'renderButton', file: 'tests/widgets/button.test.js', marker: "expect(renderButton('x'))", cls: 'doğrudan' },
  { symbol: 'parseValue', file: 'tests/parser/parse-value.test.js', marker: "expect(parseValue('2'))", cls: 'aynı ad' },
  { symbol: 'parseValue', file: 'tests/widgets/parse-value.test.js', marker: 'expect(parseValue({ value: 3 }))', cls: 'aynı ad' },
  { symbol: 'formatDate', file: 'tests/format/format-date.test.js', marker: "expect(formatDate('2026-01-02'))", cls: 'aynı ad' },
  { symbol: 'formatDate', file: 'tests/legacy/format-date.test.js', marker: "expect(formatDate('20260102'))", cls: 'aynı ad' },
  { symbol: 'Engine', file: 'tests/engine/engine.test.js', marker: 'new Engine()', cls: 'yeniden dışa aktarım' },
  { symbol: 'createApiClient', file: 'tests/api/client.test.js', marker: "createApiClient('/v1')", cls: 'yeniden dışa aktarım' },
  { symbol: 'normalizeInput', file: 'tests/util/barrel.test.js', marker: "normalizeInput(' x ')", cls: 'yeniden dışa aktarım' },
  { symbol: 'parseNumber', file: 'tests/util/barrel.test.js', marker: "parseNumber('5')", cls: 'yeniden dışa aktarım' },
  { symbol: 'Engine', file: 'tests/engine/engine-deep.test.js', marker: 'new Engine()', cls: '2 kademe' },
  { symbol: 'createApiClient', file: 'tests/api/client-deep.test.js', marker: "createApiClient('/v2')", cls: '2 kademe' },
  { symbol: 'parseNumber', file: 'tests/util/index.test.js', marker: "parseNumber('6')", cls: '2 kademe' },
  { symbol: 'formatDate', file: 'tests/format/root.test.js', marker: "formatDate('2026-04-05')", cls: '2 kademe' },
  { symbol: 'parseCommand', file: 'tests/parser/parse-command-alias.test.js', marker: "runParser(' z ')", cls: 'takma ad' },
  { symbol: 'formatDate', file: 'tests/format/format-date-alias.test.js', marker: "fmt('2026-02-03')", cls: 'takma ad' },
  { symbol: 'parseCommand', file: 'tests/parser/legacy-parser.test.js', marker: "runCommand(' q ')", cls: 'takma ad' },
  { symbol: 'camelCase', file: 'tests/util/camel-alias.test.js', marker: "toCamel('a b')", cls: 'takma ad' },
  { symbol: 'startOfDay', file: 'tests/format/day-alias.test.js', marker: "beginDay('2026-03-04')", cls: 'takma ad' },
  { symbol: 'Button', file: 'tests/widgets/button.test.js', marker: "new Button('y')", cls: 'aynı ad' },
  { symbol: 'Button', file: 'tests/legacy/button.test.js', marker: "new Button('a')", cls: 'aynı ad' },
  { symbol: 'parseCommand', file: 'tests/deep/unit/parser/parse-command.deep.test.js', marker: "parseCommand(' d ')", cls: 'uzak test' },
  { symbol: 'addNumbers', file: 'tests/deep/unit/math/math.deep.test.js', marker: 'addNumbers(2, 3)', cls: 'uzak test' },
  { symbol: 'renderButton', file: 'tests/deep/ui/button/button.deep.test.js', marker: "renderButton('z')", cls: 'uzak test' },
  { symbol: 'createApiClient', file: 'tests/deep/api/client.deep.test.js', marker: "createApiClient('/v3')", cls: 'uzak test' },
  { symbol: 'TextMeasurer', file: 'tests/metrics/text-measurer.test.js', marker: 'new TextMeasurer()', cls: 'varsayılan' },
  { symbol: 'Timer', file: 'tests/time/timer.test.js', marker: 'new Timer()', cls: 'varsayılan' },
  { symbol: 'parseCommand', file: 'tests/parser/namespace.test.js', marker: "parser.parseCommand(' n ')", cls: 'ad alanı' },
  { symbol: 'createApiClient', file: 'tests/api/namespace.test.js', marker: "api.createApiClient('/v4')", cls: 'ad alanı' },
  { symbol: 'parse_command', file: 'py/tests/test_parser.py', marker: "parse_command(' a ')", cls: 'python' },
  { symbol: 'Token', file: 'py/tests/test_models.py', marker: "Token('x')", cls: 'python' },
  { symbol: 'normalize_text', file: 'py/app.py', marker: "normalize_text(' x ')", cls: 'tüketici' },
  { symbol: 'parse_command', file: 'py/tests/test_package.py', marker: "parse_command(' b ')", cls: 'python' },
  { symbol: 'legacyRun', file: 'tests/generated/legacy-run.generated.test.js', marker: "loadGeneratedSuite('legacy-run')", cls: 'ad eşleşmesi' },
  { symbol: 'hashPassword', file: 'consumers/login.js', marker: "hashPassword('x')", cls: 'tüketici' },
  { symbol: 'loadConfig', file: 'consumers/boot.js', marker: "loadConfig('dev')", cls: 'tüketici' },
];

const writeRepo = (root, files) => {
  for (const [rel, lines] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, `${lines.join('\n')}\n`);
  }
};

const base = path.join(os.tmpdir(), 'remona-plan-D11');
fs.mkdirSync(base, { recursive: true });
const runDir = fs.mkdtempSync(path.join(base, 'run-'));
let measured = null;
let fatal = null;
let rows = [];
let classSummary = [];
let top1Count = 0;
let top5FileCount = 0;
let top5ExactCount = 0;

try {
  // ── 0. sentetik depo + D10 indeksi ───────────────────────────────────────
  const repo = path.join(runDir, 'repo');
  writeRepo(repo, FILES);

  const idx = RM.createIncrementalIndex(repo);
  const built = idx.build();
  const gen = idx.generation();
  const links = SL.createLinkIndex(idx);
  const stats = links.stats();

  check('kurulum: 77 dosya indekslendi', stats.files === Object.keys(FILES).length, `${stats.files}/${Object.keys(FILES).length}`);
  check('kurulum: D10 nesli 1', gen === 1 && built.files === stats.files, `gen=${gen} dosya=${built.files}`);
  check('kurulum: bağ indeksi kaynak dosya sayısı', stats.definitions >= 30, stats.definitions);

  // Beklenen satırlar: marker dosyada TEK geçmeli (sıralamadan bağımsız).
  const expected = [];
  const markerProblems = [];
  for (const q of QUESTIONS) {
    const lines = FILES[q.file];
    if (!lines) { markerProblems.push(`${q.file} yok`); continue; }
    const hit = lines.map((l, i) => (l.includes(q.marker) ? i + 1 : 0)).filter((n) => n > 0);
    if (hit.length !== 1) markerProblems.push(`${q.file} '${q.marker}' ${hit.length} kez`);
    expected.push({ ...q, line: hit.length === 1 ? hit[0] : -1 });
  }
  check('fixture: her sorunun marker\'ı tek satırda', markerProblems.length === 0, markerProblems.slice(0, 3).join(' | '));

  // ── 1. 40 soru: top-1 / top-5 ───────────────────────────────────────────
  const queries = [];
  for (const q of expected) {
    const res = links.linksFor(q.symbol, { generation: gen, limit: 5 });
    const exactRank = res.results.findIndex((r) => r.file === q.file && r.line === q.line);
    const fileRank = res.results.findIndex((r) => r.file === q.file);
    const exact1 = exactRank === 0;
    const in5 = exactRank >= 0;
    const file5 = fileRank >= 0;
    if (exact1) top1Count += 1;
    if (file5) top5FileCount += 1;
    if (in5) top5ExactCount += 1;
    queries.push({ q, res, exactRank, fileRank, exact1, in5, file5 });
    rows.push({
      q,
      res,
      rank: exactRank >= 0 ? exactRank + 1 : (fileRank >= 0 ? `dosya#${fileRank + 1}` : '-'),
      top1: exact1,
      top5: in5,
      file5,
    });
  }

  const totalQ = expected.length;
  const pct = (n) => Math.round((n / totalQ) * 1000) / 10;
  check(
    'kabul: ilk beşte doğru dosya ≥ 34/40 (%85)',
    top5FileCount >= Math.ceil(totalQ * 0.85),
    `${top5FileCount}/${totalQ} (${pct(top5FileCount)}%)`,
  );
  check(
    'kabul: ilk beşte dosya:satır ≥ 34/40',
    top5ExactCount >= Math.ceil(totalQ * 0.85),
    `${top5ExactCount}/${totalQ} (${pct(top5ExactCount)}%)`,
  );
  check('kabul: top-1 doğru dosya:satır', top1Count >= 1, `${top1Count}/${totalQ} (${pct(top1Count)}%)`);

  // ── 2. sözleşme: her öneri dosya + 1 tabanlı satır ──────────────────────
  const badRows = [];
  let suggestionCount = 0;
  for (const item of queries) {
    for (const r of item.res.results) {
      suggestionCount += 1;
      const problems = [];
      if (!r || typeof r !== 'object') { problems.push('nesne değil'); continue; }
      if (typeof r.file !== 'string' || !r.file) problems.push('dosya yok');
      if (!Number.isInteger(r.line) || r.line < 1) problems.push('satır geçersiz');
      if (r.kind !== 'test' && r.kind !== 'consumer') problems.push('tür geçersiz');
      if (!Number.isFinite(r.score)) problems.push('skor geçersiz');
      if (typeof r.why !== 'string' || !r.why) problems.push('gerekçe yok');
      if (problems.length) { badRows.push(`${item.q.symbol}→${r && r.file}:${r && r.line} ${problems.join(',')}`); continue; }
      const lines = FILES[r.file];
      if (!lines) badRows.push(`${r.file} fixture'da yok`);
      else if (r.line > lines.length) badRows.push(`${r.file}:${r.line} > ${lines.length}`);
    }
  }
  check('sözleşme: tüm öneriler dosya + geçerli 1 tabanlı satır taşır', badRows.length === 0, `${suggestionCount} öneri; ${badRows.slice(0, 2).join(' | ')}`);
  check('sözleşme: öneri sayısı > 0', suggestionCount > 0, suggestionCount);

  // ── 3. determinizm ──────────────────────────────────────────────────────
  const a = JSON.stringify(links.linksFor('parseCommand', { generation: gen, limit: 10 }));
  const b = JSON.stringify(links.linksFor('parseCommand', { generation: gen, limit: 10 }));
  check('determinizm: aynı sorgu iki kez aynı', a === b);
  const links2 = SL.createLinkIndex(idx);
  const c = JSON.stringify(links2.linksFor('parseCommand', { generation: gen, limit: 10 }));
  check('determinizm: yeni bağ indeksi aynı sonuç', a === c);
  const allSame = expected.every((q) => JSON.stringify(links.linksFor(q.symbol, { generation: gen, limit: 5 }).results)
    === JSON.stringify(links2.linksFor(q.symbol, { generation: gen, limit: 5 }).results));
  check('determinizm: 40 sorunun tamamı iki kurulumda aynı', allSame);

  // ── 4. nesil kapısı ─────────────────────────────────────────────────────
  const stale = links.linksFor('parseCommand', { generation: gen - 1, limit: 5 });
  check(
    'nesil: eski nesil stale_generation ile reddedilir',
    stale.ok === false && stale.stale_generation === true && stale.generation === gen
      && stale.expected === gen - 1 && Array.isArray(stale.results) && stale.results.length === 0
      && typeof stale.reason === 'string' && stale.reason.length > 0,
    JSON.stringify(stale),
  );
  const future = links.linksFor('parseCommand', { generation: gen + 5 });
  check('nesil: uyuşmayan gelecek nesil de reddedilir', future.stale_generation === true && future.results.length === 0);
  const current = links.linksFor('parseCommand', { generation: gen, limit: 3 });
  check('nesil: eşleşen nesil sonuç döndürür', current.ok === true && current.generation === gen && current.results.length === 3);

  // ── 5. bilinmeyen / boş / boş indeks ────────────────────────────────────
  const unknown = links.linksFor('boyleBirSembolYok123', { generation: gen });
  check(
    'bilinmeyen sembol: boş + neden',
    unknown.ok === true && unknown.count === 0 && unknown.results.length === 0
      && /bilinmeyen sembol/.test(unknown.reason || ''),
    JSON.stringify(unknown),
  );
  const emptyName = links.linksFor('   ', { generation: gen });
  check('boş sorgu: neden döner', emptyName.ok === true && emptyName.results.length === 0 && /boş sembol/.test(emptyName.reason || ''));

  const emptyRepo = path.join(runDir, 'empty');
  fs.mkdirSync(emptyRepo, { recursive: true });
  const emptyIdx = RM.createIncrementalIndex(emptyRepo);
  emptyIdx.build();
  const emptyLinks = SL.createLinkIndex(emptyIdx);
  const emptyRes = emptyLinks.linksFor('parseCommand');
  check(
    'boş indeks: boş + neden',
    emptyRes.ok === true && emptyRes.count === 0 && emptyRes.results.length === 0
      && /indeks boş/.test(emptyRes.reason || ''),
    JSON.stringify(emptyRes),
  );

  // ── 6. D10 parti değişikliği yeni bağları yansıtır ──────────────────────
  const addedRel = 'tests/routing/slugify.test.js';
  const beforeSlug = links.linksFor('slugify', { generation: gen, limit: 10 });
  check('parti öncesi: slugify testi yok, tüketici var', !beforeSlug.results.some((r) => r.kind === 'test')
    && beforeSlug.results.some((r) => r.file === 'consumers/router.js'), JSON.stringify(beforeSlug.results));

  const addedLines = [
    "const { slugify } = require('../../src/routing/slugify');",
    "test('slug', () => {",
    "  expect(slugify('Hello World')).toBe('hello world');",
    '});',
  ];
  fs.mkdirSync(path.join(repo, 'tests/routing'), { recursive: true });
  fs.writeFileSync(path.join(repo, addedRel), `${addedLines.join('\n')}\n`);
  const batch1 = idx.applyBatch({ added: [addedRel] });
  const gen2 = idx.generation();
  check('parti: nesil arttı', batch1.ok === true && gen2 === gen + 1, `${gen}→${gen2}`);

  const afterSlug = links.linksFor('slugify', { generation: gen2, limit: 10 });
  const newRow = afterSlug.results.find((r) => r.file === addedRel);
  check(
    'parti: yeni test bağı görünür (dosya + satır 3)',
    !!newRow && newRow.kind === 'test' && newRow.line === 3 && newRow.score > 0 && /içe aktarım/.test(newRow.why),
    JSON.stringify(newRow || null),
  );
  check('parti: eski nesil ile sorgu reddedilir', links.linksFor('slugify', { generation: gen }).stale_generation === true);
  check('parti: yeni nesil generation taşır', afterSlug.generation === gen2);

  fs.rmSync(path.join(repo, addedRel));
  const batch2 = idx.applyBatch({ removed: [addedRel] });
  const afterRemove = links.linksFor('slugify', { generation: idx.generation(), limit: 10 });
  check('parti: silinen test bağı dönmez', batch2.generation === gen2 + 1
    && !afterRemove.results.some((r) => r.file === addedRel)
    && afterRemove.results.some((r) => r.file === 'consumers/router.js'), JSON.stringify(afterRemove.results));

  // ── 7. enjekte edilebilir indeks (fs olmadan) ───────────────────────────
  const injected = SL.createLinkIndex({
    generation: 3,
    files: [
      { rel: 'lib/a.js', symbols: [{ name: 'alpha', kind: 'fn', line: 1 }], text: 'function alpha() {}\n' },
      { rel: 'tests/a.test.js', symbols: [], text: "import { alpha } from '../lib/a';\nalpha();\n" },
    ],
  });
  const inj = injected.linksFor('alpha', { generation: 3, limit: 5 });
  check(
    'enjeksiyon: düz nesne indeksi fs olmadan bağ kurar',
    inj.ok === true && inj.results.length === 1 && inj.results[0].file === 'tests/a.test.js'
      && inj.results[0].line === 2 && inj.results[0].kind === 'test',
    JSON.stringify(inj.results),
  );
  const injStale = injected.linksFor('alpha', { generation: 2 });
  check('enjeksiyon: nesil kapısı düz indekste de çalışır', injStale.stale_generation === true);

  const snapshot = SL.createLinkIndex({
    generation: 4,
    map: {
      files: [
        { rel: 'lib/b.js', symbols: [{ name: 'beta', kind: 'fn', line: 1 }], text: 'function beta() {}\n' },
        { rel: 'app.js', symbols: [], text: "const { beta } = require('./lib/b');\nbeta();\n" },
      ],
    },
  });
  const snapRes = snapshot.linksFor('beta', { generation: 4, limit: 5 });
  check('enjeksiyon: snapshot sarmalı kabul edilir', snapRes.ok === true
    && snapRes.results.some((r) => r.file === 'app.js' && r.kind === 'consumer' && r.line === 2), JSON.stringify(snapRes.results));

  // ── 8. yardımcılar ve ağsızlık ──────────────────────────────────────────
  check('yardımcı: test yolu kuralları', SL.isTestPath('a.test.js') && SL.isTestPath('tests/a.js')
    && SL.isTestPath('__tests__/a.js') && SL.isTestPath('py/test_a.py') && SL.isTestPath('go/a_test.go')
    && !SL.isTestPath('src/a.js') && !SL.isTestPath('src/latest.js'));
  check('yardımcı: ad parçalama', JSON.stringify(SL.splitName('parseCommand')) === '["parse","command"]'
    && JSON.stringify(SL.splitName('format_date')) === '["format","date"]');
  check('yardımcı: JS göreli çözümleme',
    SL.resolveSpecifier('tests/a.test.js', '../src/a', new Set(['src/a.js']), 'js') === 'src/a.js');
  check('yardımcı: Python noktalı çözümleme',
    SL.resolveSpecifier('py/tests/test_a.py', 'pkg.mod', new Set(['py/pkg/mod.py']), 'py') === 'py/pkg/mod.py'
    && SL.resolveSpecifier('py/pkg/__init__.py', '.parser', new Set(['py/pkg/parser.py']), 'py') === 'py/pkg/parser.py');

  const mod = SL.parseModule("import { a as b } from './x';\nexport { c as d } from './y';\n", 'js');
  check('yardımcı: import/reexport ayrıştırma',
    mod.imports.length === 1 && mod.imports[0].names[0].imported === 'a' && mod.imports[0].names[0].local === 'b'
      && mod.reexports.length === 1 && mod.reexports[0].exported === 'd' && mod.reexports[0].imported === 'c');

  const src = fs.readFileSync(path.join(appDir, 'providers', 'symbol-links.js'), 'utf8');
  const networky = /require\(['"](?:http|https|net|tls|dns|dgram|child_process)['"]\)/.test(src)
    || /\bfetch\s*\(/.test(src) || /node:https?/.test(src);
  check('ağsız: modül yalnız fs/path kullanır', !networky);

  const w = SL.WEIGHTS;
  check('ağırlıklar: import > başvuru > ad eşleşmesi',
    w.import > w.namespace && w.namespace > w.reference && w.reference > w.name && w.testBonus > 0);

  // ── sınıf özeti (tablo için) ────────────────────────────────────────────
  const byClass = new Map();
  for (const q of rows) {
    const c = q.q.cls;
    const s = byClass.get(c) || { total: 0, top1: 0, top5: 0 };
    s.total += 1;
    if (q.top1) s.top1 += 1;
    if (q.top5) s.top5 += 1;
    byClass.set(c, s);
  }
  classSummary = [...byClass.entries()].map(([cls, s]) => ({ cls, ...s }))
    .sort((x, y) => (x.cls < y.cls ? -1 : x.cls > y.cls ? 1 : 0));

  measured = round(now() - started);
} catch (e) {
  fatal = e;
} finally {
  try { fs.rmSync(runDir, { recursive: true, force: true }); } catch { /* yoksay */ }
  try { fs.rmdirSync(base); } catch { /* doluysa kalsın */ }
}

// ── rapor ──────────────────────────────────────────────────────────────────
if (fatal) {
  console.log(`FAIL ölçüm çöktü → ${fatal && fatal.stack ? fatal.stack : fatal}`);
}
let pass = 0;
for (const r of results) {
  if (r.ok) { pass++; continue; }
  console.log(`FAIL ${r.name}${r.detail ? ` → ${r.detail}` : ''}`);
}

if (rows.length) {
  console.log('\n── 40 soru tablosu (D11) ──');
  console.log('#    sembol            beklenen dosya:satır                              sınıf               sıra   top1   top5');
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const sym = String(row.q.symbol).padEnd(17);
    const where = `${row.q.file}:${row.q.line}`;
    const w = where.length > 48 ? `${where.slice(0, 45)}...` : where.padEnd(48);
    const cls = String(row.q.cls).padEnd(19);
    const rank = String(row.rank).padStart(5);
    console.log(`${String(i + 1).padStart(2)}   ${sym} ${w} ${cls} ${rank}   ${row.top1 ? 'var ' : 'yok '}   ${row.top5 ? 'var' : 'YOK'}`);
  }

  console.log('\n── sınıf özeti ──');
  console.log('sınıf                 soru   top1   top5');
  for (const s of classSummary) {
    console.log(`${String(s.cls).padEnd(20)} ${String(s.total).padStart(4)}   ${String(s.top1).padStart(4)}   ${String(s.top5).padStart(4)}`);
  }
  console.log(`\ntop-1: ${top1Count}/${rows.length} (%${round((top1Count / rows.length) * 100)}), `
    + `top-5 dosya: ${top5FileCount}/${rows.length} (%${round((top5FileCount / rows.length) * 100)}), `
    + `top-5 dosya:satır: ${top5ExactCount}/${rows.length} (%${round((top5ExactCount / rows.length) * 100)})`);
}

if (measured != null) console.log(`süre: ${measured} ms`);
console.log(`\n=== symbollinks-check === ${pass}/${results.length} geçti`);
process.exit(pass === results.length && !fatal ? 0 : 1);
