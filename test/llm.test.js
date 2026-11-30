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
