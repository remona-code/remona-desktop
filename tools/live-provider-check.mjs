#!/usr/bin/env node
// reMona — Live provider end-to-end verification (opt-in via .env.live or env vars).
//
// Zero hardcoded provider URLs, brand names, or credentials.
// Copy `.env.live.example` to `.env.live` (gitignored) and set:
//   REMONA_LIVE_BASE_URL   — Chat Completions compatible /v1 base URL
//   REMONA_LIVE_API_KEY    — Bearer API key
//   REMONA_LIVE_MODEL      — Model id to test (optional; falls back to first /models entry)
//   REMONA_LIVE_TIMEOUT_MS — Request timeout in ms (default 60000)
//
// Usage:
//   node tools/live-provider-check.mjs            (skips cleanly with exit 0 if unconfigured)
//   node tools/live-provider-check.mjs --require  (fails with exit 1 if unconfigured)
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const REQUIRE_LIVE = process.argv.includes('--require');

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && !process.env[key]) process.env[key] = val;
  }
}

loadEnvFile(path.join(ROOT, '.env.live'));

const BASE_URL = String(process.env.REMONA_LIVE_BASE_URL || '').trim().replace(/\/+$/, '');
const API_KEY = String(process.env.REMONA_LIVE_API_KEY || '').trim();
let MODEL = String(process.env.REMONA_LIVE_MODEL || '').trim();
const TIMEOUT_MS = Math.max(10000, Number(process.env.REMONA_LIVE_TIMEOUT_MS) || 60000);

const configured = Boolean(
  BASE_URL
  && /^https?:\/\//i.test(BASE_URL)
  && !/api\.example\.(com|invalid)/i.test(BASE_URL)
  && API_KEY,
);

if (!configured) {
  const msg = 'SKIP: live provider check unconfigured (set REMONA_LIVE_BASE_URL and REMONA_LIVE_API_KEY in .env.live or environment).';
  console.log(msg);
  process.exit(REQUIRE_LIVE ? 1 : 0);
}

const { ProviderStore } = require(path.join(ROOT, 'providers', 'store.js'));
const { createProviderGateway } = require(path.join(ROOT, 'providers', 'gateway.js'));
const { runLocalAgent } = require(path.join(ROOT, 'providers', 'agent.js'));

const results = [];
const check = (name, cond, detail = '') => {
  results.push({ name, pass: !!cond, detail: String(detail || '') });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-live-'));
const userData = path.join(tmpDir, 'userData');
const workspace = path.join(tmpDir, 'workspace');
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(workspace, { recursive: true });

let gw = null;
try {
  // 1) ProviderStore registration + /models discovery
  const store = new ProviderStore({
    userDataDir: userData,
    encryption: null,
  });
  store.load();
  const saved = store.saveProvider({
    preset: 'custom',
    name: 'Live Check Endpoint',
    baseUrl: BASE_URL,
    kind: 'openai',
    auth: 'bearer',
    apiKey: API_KEY,
    enabled: true,
    models: MODEL ? [{ id: MODEL, name: MODEL, toolCall: true }] : [],
  });
  check('store saves custom live provider', Boolean(saved && saved.id), saved && saved.id);

  // Start local gateway for /models + /v1/chat/completions
  gw = createProviderGateway({ store, log: () => {} });
  const started = await gw.start();
  check('local gateway starts on loopback', Boolean(started && started.url && started.token), started && started.url);

  // 2) Fetch models via gateway (/v1/models proxy)
  const modelsRes = await gw.fetchModelsNow(saved.id);
  const discovered = Array.isArray(modelsRes && modelsRes.models) ? modelsRes.models : [];
  if (!MODEL && discovered.length) MODEL = discovered[0].id;
  check('model list discovery or explicit model configured', Boolean(MODEL),
    discovered.length ? `${discovered.length} models (selected: ${MODEL})` : `explicit model: ${MODEL}`);

  // 3) Streaming /v1/chat/completions via local gateway
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const resp = await fetch(`${started.url}/v1/chat/completions`, {
      method: 'POST',
      signal: ac.signal,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${started.token}`,
      },
      body: JSON.stringify({
        model: `${saved.id}::${MODEL}`,
        stream: true,
        max_tokens: 64,
        messages: [{ role: 'user', content: 'Reply with exactly: PONG' }],
      }),
    });
    const raw = await resp.text();
    const lines = raw.split(/\r?\n/).filter((l) => l.startsWith('data:'));
    let content = '';
    for (const l of lines) {
      const payload = l.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const j = JSON.parse(payload);
        const delta = j.choices?.[0]?.delta?.content;
        if (typeof delta === 'string') content += delta;
      } catch { /* ignore partial */ }
    }
    check('streaming /v1/chat/completions succeeds', resp.ok && content.trim().length > 0,
      `status=${resp.status} reply=${JSON.stringify(content.trim().slice(0, 60))}`);
  } finally {
    clearTimeout(timer);
  }

  // 4) Multi-turn local agent run: create probe.txt and read it back
  const events = [];
  const provider = store.getFull(saved.id);
  const agentAc = new AbortController();
  const agentTimer = setTimeout(() => agentAc.abort(), TIMEOUT_MS);
  try {
    await runLocalAgent({
      provider,
      signal: agentAc.signal,
      request: {
        model: MODEL,
        mode: 'full',
        workspace,
        maxTurns: 6,
        task: 'Create a file named probe.txt in the workspace containing exactly REMONA_LIVE_OK, then read it back and confirm.',
      },
      emit: (ev, data) => events.push({ ev, data }),
      log: () => {},
    });
    const probePath = path.join(workspace, 'probe.txt');
    const exists = fs.existsSync(probePath);
    const body = exists ? fs.readFileSync(probePath, 'utf8').trim() : '';
    check('local agent writes probe.txt in temp workspace', exists && body.includes('REMONA_LIVE_OK'),
      exists ? JSON.stringify(body.slice(0, 60)) : 'probe.txt missing');
    check('local agent emitted tool + completion events', events.length > 0, `${events.length} events`);
  } finally {
    clearTimeout(agentTimer);
  }
} catch (err) {
  check('live provider run completed without uncaught error', false, err && err.message || String(err));
} finally {
  if (gw && typeof gw.stop === 'function') {
    try { await gw.stop(); } catch { /* ignore */ }
  }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
}

const failed = results.filter((r) => !r.pass).length;
console.log(`\nlive-provider-check: ${failed ? 'FAIL' : 'PASS'} (${results.length - failed}/${results.length})`);
process.exit(failed ? 1 : 0);
