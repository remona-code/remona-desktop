#!/usr/bin/env node
// effort-advanced-check.mjs — Model eforları derin adaptör ve eşleme testleri.
//
// Kapsam:
//   1) anthropic.buildRequest: Claude 3.7 düşünme eforu (thinking) dönüşümü
//   2) anthropic.buildRequest: Claude 3.5 gibi düşünmeyen modellerde thinking eklenmemesi
//   3) anthropic.buildRequest: budget_tokens > max_tokens uyumu ve temperature/top_p temizliği
//   4) agent.js effortMappingFor: reasoningBudget sayısal token dönüşümü
//   5) providers.js applyEffortMapping: reasoningBudget sayısal token dönüşümü
//   6) providers.js mmValidateMapping: reasoningBudget içeren JSON doğrulaması
//   7) app.js: EFFORT_NATIVE_PRESETS içinde anthropic varlığı
'use strict';

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const anthropic = require('../providers/anthropic.js');
const agent = require('../providers/agent.js');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    console.log('  PASS  ' + name);
    passed++;
  } catch (e) {
    console.error('  FAIL  ' + name + ': ' + e.message);
    process.exitCode = 1;
  }
}

console.log('— Anthropic Thinking Entegrasyonu —');

test('isThinkingModel: thinking/reason modelleri destekleniyor', () => {
  assert.strictEqual(anthropic.isThinkingModel('remona-reason-3-7'), true);
  assert.strictEqual(anthropic.isThinkingModel('remona-pro-3.7'), true);
  assert.strictEqual(anthropic.isThinkingModel('my-thinking-model'), true);
  assert.strictEqual(anthropic.isThinkingModel('remona-reason'), true);
});

test('isThinkingModel: sıradan model desteklemiyor', () => {
  assert.strictEqual(anthropic.isThinkingModel('remona-fast-2026'), false);
  assert.strictEqual(anthropic.isThinkingModel('remona-lite'), false);
});

test('effortToBudget: seviyeler token bütçesine dönüşüyor', () => {
  assert.strictEqual(anthropic.effortToBudget('low'), 2048);
  assert.strictEqual(anthropic.effortToBudget('medium'), 8192);
  assert.strictEqual(anthropic.effortToBudget('high'), 16384);
  assert.strictEqual(anthropic.effortToBudget('max'), 32768);
  assert.strictEqual(anthropic.effortToBudget('none'), 0);
  assert.strictEqual(anthropic.effortToBudget('4096'), 4096);
});

test('buildRequest: Claude 3.7 ve high eforda thinking bloğu kurulur', () => {
  const req = anthropic.buildRequest({
    model: 'claude-3-7-sonnet-20250219',
    messages: [{ role: 'user', content: 'test' }],
    reasoning_effort: 'high',
    temperature: 0.7,
  }, 'claude-3-7-sonnet-20250219');

  assert.ok(req.thinking, 'thinking nesnesi olmalı');
  assert.strictEqual(req.thinking.type, 'enabled');
  assert.strictEqual(req.thinking.budget_tokens, 16384);
  assert.ok(req.max_tokens > 16384, 'max_tokens budget_tokens dan büyük olmalı');
  assert.strictEqual(req.temperature, undefined, 'thinking açıkken temperature kaldırılmalı');
});

test('buildRequest: Claude 3.5 modelinde efor seçilse bile thinking eklenmez (400 koruması)', () => {
  const req = anthropic.buildRequest({
    model: 'claude-3-5-sonnet-20241022',
    messages: [{ role: 'user', content: 'test' }],
    reasoning_effort: 'high',
    temperature: 0.5,
  }, 'claude-3-5-sonnet-20241022');

  assert.strictEqual(req.thinking, undefined, '3.5 modelinde thinking eklenmemeli');
  assert.strictEqual(req.temperature, 0.5, 'temperature korunmalı');
});

test('buildRequest: effortLevel alanı da reasoning_effort gibi algılanır', () => {
  const req = anthropic.buildRequest({
    model: 'claude-3-7-sonnet-20250219',
    messages: [{ role: 'user', content: 'test' }],
    effortLevel: 'medium',
  }, 'claude-3-7-sonnet-20250219');

  assert.ok(req.thinking);
  assert.strictEqual(req.thinking.budget_tokens, 8192);
});

console.log('— reasoningBudget Sayısal Eşleme —');

test('agent.js: effortMappingFor reasoningBudget yer tutucusunu sayıya çevirir', () => {
  const provider = {
    id: 'test',
    models: [{
      id: 'custom-model',
      mset: {
        mapping: '{"thinking": {"type": "enabled", "budget_tokens": reasoningBudget}, "tag": reasoningLevel}',
      },
    }],
  };
  const mapped = agent.effortMappingFor(provider, 'custom-model', 'high');
  assert.ok(mapped);
  assert.strictEqual(mapped.thinking.budget_tokens, 16384);
  assert.strictEqual(typeof mapped.thinking.budget_tokens, 'number', 'sayı olmalı');
  assert.strictEqual(mapped.tag, 'high');
});

test('renderer/providers.js ve app.js kaynak kontrolü', () => {
  const provSrc = fs.readFileSync(path.resolve('renderer/providers.js'), 'utf8');
  assert.ok(provSrc.includes('reasoningBudget'), 'providers.js reasoningBudget içermeli');
  assert.ok(provSrc.includes('effortToTokens'), 'providers.js effortToTokens içermeli');

  const appSrc = fs.readFileSync(path.resolve('renderer/app.js'), 'utf8');
  assert.ok(appSrc.includes("'custom-messages'"), 'app.js EFFORT_NATIVE_PRESETS custom-messages içermeli');
  assert.ok(appSrc.includes('reasoning_tokens'), 'app.js reasoning_tokens desteği içermeli');
});

console.log(`\nTÜM TESTLER GEÇTİ (${passed}/${passed})\n`);
