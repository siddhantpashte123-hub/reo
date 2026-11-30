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
