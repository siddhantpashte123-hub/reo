'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

// isolate config/keys into a temp home before requiring anything that reads it
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'reo-connect-'));
process.env.REO_HOME = HOME;

const { detectProvider, candidatesFor, connect } = require('../src/connect');
const { readConfig, getSecret } = require('../src/config');

function mockServer(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

test('keys are recognised by shape', () => {
  assert.strictEqual(detectProvider('AQ.Ab8RN6LQO81rlP70Ezc'), 'gemini');
  assert.strictEqual(detectProvider('AIzaSyD-1234567890abcdef'), 'gemini');
  assert.strictEqual(detectProvider('gsk_abcdefghijklmnopqrstuvwx'), 'groq');
  assert.strictEqual(detectProvider('sk-or-v1-abcdef1234567890'), 'openrouter');
  assert.strictEqual(detectProvider('sk-proj-abcdefghijklmnopqrstuvwxyz'), 'openai');
  assert.strictEqual(detectProvider('nonsense'), null);
  assert.strictEqual(detectProvider(''), null);
});

test('the detected provider is probed first', () => {
  assert.strictEqual(candidatesFor('gsk_abcdefghijklmnopqrstuvwx')[0], 'groq');
  assert.strictEqual(candidatesFor('nonsense')[0], 'gemini');
});

test('connect saves a verified model and the key (gemini)', async () => {
  const s = await mockServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url.includes('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(
          JSON.stringify({
            models: [{ name: 'models/gemini-2.5-flash' }, { name: 'models/gemini-flash-latest' }, { name: 'models/text-embedding-004' }],
          })
        );
      }
      const payload = JSON.parse(body || '{}');
      if (payload.model !== 'gemini-flash-latest') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end('{"error":{"message":"no longer available to new users"}}');
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
    });
  });
  const base = `http://127.0.0.1:${s.address().port}/v1beta/openai`;
  const out = await connect({ apiKey: 'AQ.Ab8RN6LQO81rlP70Ezc', baseUrl: base });
  s.close();

  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.providerId, 'gemini');
  assert.strictEqual(out.detected, true);
  assert.strictEqual(out.model, 'gemini-flash-latest', 'retired id must be healed at connect time');
  assert.strictEqual(out.verified, true);

  const cfg = readConfig();
  assert.strictEqual(cfg.provider, 'gemini');
  assert.strictEqual(cfg.model, 'gemini-flash-latest');
  assert.strictEqual(getSecret('GEMINI_API_KEY'), 'AQ.Ab8RN6LQO81rlP70Ezc');
});

test('connect reports a network failure instead of blaming every provider', async () => {
  const err = await connect({ apiKey: 'AQ.deadbeefdeadbeef00', baseUrl: 'http://127.0.0.1:9/v1beta/openai' }).catch((e) => e);
  assert.ok(err instanceof Error);
  assert.strictEqual(err.code, 'network');
  assert.match(err.message, /Cannot reach/);
  assert.match(err.hint, /curl/);
});

test('a rejected key is reported per provider', async () => {
  const s = await mockServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end('{"error":{"message":"invalid api key"}}');
    });
  });
  const err = await connect({
    apiKey: 'AQ.AAAAAAAAAAAAAAAAAA',
    providerId: 'gemini',
    baseUrl: `http://127.0.0.1:${s.address().port}/v1beta/openai`,
  }).catch((e) => e);
  s.close();
  assert.ok(!err.ok, 'should not succeed');
  assert.ok(Array.isArray(err.tried) && err.tried.length >= 1);
  assert.match(err.tried[0].reason, /key rejected/i);
});
