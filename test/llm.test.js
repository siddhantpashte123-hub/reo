'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');

const { streamChat, chatOnce, explainHttpError, ReoError } = require('../src/llm');

const client = {
  providerId: 'custom',
  provider: { id: 'custom', label: 'Mock', supportsTools: true },
  apiKey: 'x',
  baseUrl: 'http://127.0.0.1:0/v1',
  model: 'mock',
  temperature: 0.2,
  maxTokens: 100,
};

function mockServer(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

test('streams text and tool calls from SSE', async () => {
  const s = await mockServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Hel' } }] }) + '\n\n');
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'lo' } }] }) + '\n\n');
      res.write(
        'data: ' +
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: 'c1', type: 'function', function: { name: 'shell', arguments: '{"comm' } },
                  ],
                },
              },
            ],
          }) +
          '\n\n'
      );
      res.write(
        'data: ' +
          JSON.stringify({
            choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'and":"ls"}' } }] }, finish_reason: 'tool_calls' }],
          }) +
          '\n\n'
      );
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  const c = { ...client, baseUrl: `http://127.0.0.1:${s.address().port}/v1` };
  const deltas = [];
  const r = await streamChat({ messages: [{ role: 'user', content: 'hi' }], client: c, onDelta: (t) => deltas.push(t) });
  s.close();
  assert.strictEqual(r.text, 'Hello');
  assert.deepStrictEqual(deltas, ['Hel', 'lo']);
  assert.strictEqual(r.toolCalls.length, 1);
  assert.strictEqual(r.toolCalls[0].function.name, 'shell');
  assert.deepStrictEqual(JSON.parse(r.toolCalls[0].function.arguments), { command: 'ls' });
});

test('explains auth and rate-limit errors', () => {
  assert.match(explainHttpError(401, 'nope').message, /rejected/i);
  const rl = explainHttpError(429, '');
  assert.strictEqual(rl.retryable, true);
  assert.ok(rl instanceof ReoError);
});

test('chatOnce rejects html responses with a hint', async () => {
  const s = await mockServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html>not an api</html>');
    });
  });
  const c = { ...client, baseUrl: `http://127.0.0.1:${s.address().port}/v1` };
  await assert.rejects(() => chatOnce({ client: c, messages: [{ role: 'user', content: 'x' }] }), /unexpected/i);
  s.close();
});

test('404 with a model message → model_not_found + provider detail', () => {
  const e = explainHttpError(
    404,
    JSON.stringify({ error: { message: 'The model `llama-3.3-70b-versatile` does not exist', code: 'model_not_found' } }),
    { model: 'llama-3.3-70b-versatile', providerLabel: 'Groq' }
  );
  assert.strictEqual(e.code, 'model_not_found');
  assert.match(e.message, /llama-3\.3-70b-versatile/);
  assert.match(e.detail, /does not exist/);
  assert.match(e.hint, /reo models/);
});

test('404 without a model message → bad_base_url', () => {
  const e = explainHttpError(404, '<html>404 Not Found</html>', { model: 'x', providerLabel: 'Groq' });
  assert.strictEqual(e.code, 'bad_base_url');
  assert.match(e.hint, /\/v1/);
});

test('pickWorkingModel falls back to a live id and remembers nothing bogus', async () => {
  const s = await mockServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'openai/gpt-oss-120b' }, { id: 'qwen/qwen3-32b' }] }));
    });
  });
  const { pickWorkingModel } = require('../src/llm');
  const c = {
    ...client,
    baseUrl: `http://127.0.0.1:${s.address().port}/v1`,
    model: 'llama-3.3-70b-versatile',
    provider: { id: 'groq', label: 'Groq', models: [{ id: 'llama-3.3-70b-versatile' }] },
  };
  const pick = await pickWorkingModel(c, { prefer: 'llama-3.3-70b-versatile' });
  s.close();
  assert.ok(pick.model, 'should find some model');
  assert.notStrictEqual(pick.model, 'llama-3.3-70b-versatile');
  assert.deepStrictEqual(pick.available.sort(), ['openai/gpt-oss-120b', 'qwen/qwen3-32b']);
});

test('429 carries retry-after and waits before retrying the same turn', async () => {
  let hits = 0;
  const s = await mockServer((req, res) => {
    req.resume();
    req.on('end', () => {
      hits++;
      if (hits === 1) {
        res.writeHead(429, { 'Content-Type': 'application/json', 'retry-after': '1' });
        return res.end(JSON.stringify({ error: { message: 'Rate limit reached' } }));
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'ok after wait' } }] }) + '\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  const c = { ...client, baseUrl: `http://127.0.0.1:${s.address().port}/v1` };
  const notices = [];
  const started = Date.now();
  const r = await streamChat({
    messages: [{ role: 'user', content: 'hi' }],
    client: c,
    onRetry: (n) => notices.push(n),
  });
  s.close();
  assert.strictEqual(r.text, 'ok after wait');
  assert.strictEqual(notices.length, 1);
  assert.ok(notices[0].waitSec >= 1, 'should honour retry-after');
  assert.ok(Date.now() - started >= 900, 'should actually wait');
});

test('pickWait uses retry-after, else backoff, and never exceeds the cap', () => {
  const { pickWait, MAX_AUTO_WAIT, ReoError } = require('../src/llm');
  assert.strictEqual(pickWait(new ReoError('x', { retryAfter: 12 }), 1), 13);
  assert.ok(pickWait(new ReoError('x', { retryAfter: 9999 }), 1) <= MAX_AUTO_WAIT);
  const backoff = pickWait(new ReoError('x', {}), 2);
  assert.ok(backoff > 3 && backoff <= 21);
});

test('gemini is a first-class free provider', () => {
  const { PROVIDERS } = require('../src/providers');
  assert.ok(PROVIDERS.gemini, 'gemini provider must exist');
  assert.match(PROVIDERS.gemini.baseUrl, /generativelanguage\.googleapis\.com\/v1beta\/openai$/);
  assert.strictEqual(PROVIDERS.gemini.keyEnv, 'GEMINI_API_KEY');
  assert.ok(PROVIDERS.gemini.models.some((m) => m.recommended));
});

test('gemini "models/…" ids are normalised and non-chat ids dropped', () => {
  const { toChatModels } = require('../src/models');
  const out = toChatModels([
    'models/gemini-flash-latest',
    'models/gemini-2.5-flash-image',
    'models/text-embedding-004',
    'models/gemini-flash-latest',
    'models/gemini-2.5-pro',
  ]);
  assert.deepStrictEqual(out, ['gemini-flash-latest', 'gemini-2.5-pro']);
});

test('/models output is already bare ids (as the picker expects)', async () => {
  const s = await mockServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'models/gemini-flash-latest' }, { id: 'models/gemini-2.5-flash-preview-tts' }] }));
    });
  });
  const { listRemoteModels } = require('../src/llm');
  const ids = await listRemoteModels({ ...client, baseUrl: `http://127.0.0.1:${s.address().port}/v1` });
  s.close();
  assert.deepStrictEqual(ids, ['gemini-flash-latest']);
});

test('findVerifiedModel skips ids that 404 in chat and returns a working one', async () => {
  let calls = [];
  const s = await mockServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url.endsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(
          JSON.stringify({ data: [{ id: 'models/gemini-2.5-flash' }, { id: 'models/gemini-2.5-flash-image' }, { id: 'models/gemini-flash-latest' }] })
        );
      }
      const payload = JSON.parse(body || '{}');
      calls.push(payload.model);
      if (payload.model !== 'gemini-flash-latest') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'This model is no longer available to new users' } }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
    });
  });
  const { findVerifiedModel } = require('../src/llm');
  const found = await findVerifiedModel(
    { ...client, baseUrl: `http://127.0.0.1:${s.address().port}/v1`, model: 'gemini-2.5-flash', provider: { id: 'gemini', label: 'Gemini', models: [] } },
    { prefer: 'gemini-2.5-flash', limit: 3 }
  );
  s.close();
  assert.strictEqual(found.model, 'gemini-flash-latest');
  assert.ok(!calls.includes('gemini-2.5-flash-image'), 'should not waste a call on image models');
});

test('ping gives up instead of hanging forever', async () => {
  const s = await mockServer((req, res) => {
    req.resume(); // never respond
  });
  const { ping, ReoError, TIMEOUTS } = require('../src/llm');
  const t0 = Date.now();
  TIMEOUTS.ping = 400; // shrink for the test
  let err;
  try {
    await ping({ ...client, baseUrl: `http://127.0.0.1:${s.address().port}/v1` });
  } catch (e) {
    err = e;
  }
  s.close();
  assert.ok(err instanceof ReoError, 'expected a ReoError');
  assert.strictEqual(err.code, 'timeout');
  assert.ok(Date.now() - t0 < 3000, 'should not hang');
  assert.match(err.message, /did not respond/i);
});

test('idle watchdog reports a stalled stream instead of looping silently', async () => {
  const s = await mockServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
    // then silence
  });
  const { withIdleWatchdog } = require('../src/llm');
  const res = await fetch(`http://127.0.0.1:${s.address().port}/`);
  const reader = withIdleWatchdog(res, 300).getReader();
  const first = await reader.read();
  assert.ok(first.value);
  await assert.rejects(() => reader.read(), (e) => e.stalled === true && e.code === 'timeout');
  s.close();
});

test('a stalled stream after output is not silently re-sent', async () => {
  let chats = 0;
  const s = await mockServer((req, res) => {
    chats++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
  });
  const { streamChat, TIMEOUTS, ReoError } = require('../src/llm');
  TIMEOUTS.idle = 300;
  let text = '';
  let err;
  try {
    await streamChat({
      client: { ...client, baseUrl: `http://127.0.0.1:${s.address().port}/v1` },
      messages: [{ role: 'user', content: 'hi' }],
      onDelta: (t) => (text += t),
    });
  } catch (e) {
    err = e;
  }
  s.close();
  assert.strictEqual(text, 'partial');
  assert.ok(err instanceof ReoError);
  assert.strictEqual(chats, 1, 'must not re-POST a half-streamed reply');
  assert.match(err.message, /stalled/i);
});

test('ping gives up instead of hanging forever', async () => {
  const s = await mockServer((req) => req.resume()); // never answers
  const { ping, ReoError, TIMEOUTS } = require('../src/llm');
  const saved = TIMEOUTS.ping;
  TIMEOUTS.ping = 400;
  const t0 = Date.now();
  const err = await ping({ ...client, baseUrl: `http://127.0.0.1:${s.address().port}/v1` }).catch((e) => e);
  TIMEOUTS.ping = saved;
  s.close();
  assert.ok(err instanceof ReoError);
  assert.strictEqual(err.code, 'timeout');
  assert.ok(Date.now() - t0 < 3000, 'must not hang');
});

test('idle watchdog reports a stalled stream', async () => {
  const s = await mockServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
  });
  const { withIdleWatchdog } = require('../src/llm');
  const res = await fetch(`http://127.0.0.1:${s.address().port}/`);
  const reader = withIdleWatchdog(res, 300).getReader();
  assert.ok((await reader.read()).value);
  await assert.rejects(() => reader.read(), (e) => e.stalled === true && e.code === 'timeout');
  s.close();
});

test('a stalled stream after output is not silently re-sent', async () => {
  let chats = 0;
  const s = await mockServer((req, res) => {
    chats++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
  });
  const { streamChat, TIMEOUTS, ReoError } = require('../src/llm');
  const saved = TIMEOUTS.idle;
  TIMEOUTS.idle = 300;
  let text = '';
  const err = await streamChat({
    client: { ...client, baseUrl: `http://127.0.0.1:${s.address().port}/v1` },
    messages: [{ role: 'user', content: 'hi' }],
    onDelta: (t) => (text += t),
  }).catch((e) => e);
  TIMEOUTS.idle = saved;
  s.close();
  assert.strictEqual(text, 'partial');
  assert.ok(err instanceof ReoError);
  assert.strictEqual(chats, 1, 'must not re-POST a half-streamed reply');
  assert.match(err.message, /stalled/i);
});

test('rate-limit waits are whole seconds and capped', () => {
  const { pickWait, MAX_RATE_WAIT } = require('../src/llm');
  const w = pickWait({ retryAfter: 60 }, 1);
  assert.ok(w <= MAX_RATE_WAIT);
  assert.strictEqual(Math.ceil(w), Math.ceil(Number(w.toFixed(2))));
  assert.ok(pickWait({}, 3) <= MAX_RATE_WAIT);
});

test('a provider with a fallback key gets no rate-limit retries (switch instead)', async () => {
  const s = await mockServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(429, { 'Content-Type': 'application/json', 'retry-after': '5' });
      res.end('{"error":{"message":"quota exceeded"}}');
    });
  });
  const notices = [];
  const t0 = Date.now();
  const err = await streamChat({
    client: { ...client, baseUrl: `http://127.0.0.1:${s.address().port}/v1` },
    messages: [{ role: 'user', content: 'hi' }],
    maxRateRetries: 0,
    onRetry: (n) => notices.push(n),
  }).catch((e) => e);
  s.close();
  assert.strictEqual(err.code, 'rate_limit');
  assert.strictEqual(notices.length, 0, 'must not wait when another key can take over');
  assert.ok(Date.now() - t0 < 2000);
});

test('model ids are attributed to the right provider', () => {
  const { modelProvider } = require('../src/llm');
  assert.strictEqual(modelProvider('gemini-flash-latest'), 'gemini');
  assert.strictEqual(modelProvider('openai/gpt-oss-120b'), 'groq');
  assert.strictEqual(modelProvider('qwen/qwen3-coder:free'), 'openrouter');
  assert.strictEqual(modelProvider('gpt-4o-mini'), 'openai');
  assert.strictEqual(modelProvider('octo-custom-x'), null);
});

test('a cross-provider model is rejected before any request is made', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'reo-mismatch-'));
  const saved = process.env.REO_HOME;
  process.env.REO_HOME = home;
  // re-require so config paths point at the temp home
  for (const k of Object.keys(require.cache)) if (k.includes('/src/')) delete require.cache[k];
  const cfg = require('../src/config');
  const llm = require('../src/llm');
  cfg.updateConfig({ provider: 'openrouter', model: 'gemini-flash-latest' });
  cfg.setSecret('OPENROUTER_API_KEY', 'sk-or-x');
  assert.throws(() => llm.resolveClient(), (e) => e.code === 'provider_mismatch');
  cfg.updateConfig({ model: 'qwen/qwen3-coder:free' });
  assert.strictEqual(llm.resolveClient().model, 'qwen/qwen3-coder:free');
  process.env.REO_HOME = saved;
  for (const k of Object.keys(require.cache)) if (k.includes('/src/')) delete require.cache[k];
});
