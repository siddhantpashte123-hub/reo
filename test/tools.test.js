'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reo-test-'));
process.env.REO_HOME = path.join(tmp, 'home');

const tools = require('../src/tools');
const { readConfig, updateConfig, setSecret, getSecret, maskSecret } = require('../src/config');
const { PROVIDERS, recommendedModel } = require('../src/providers');
const { sanitizeHistory } = require('../src/agent');
const { buildSystemPrompt } = require('../src/prompt');

test('config round trip + secrets', () => {
  updateConfig({ provider: 'groq', model: 'llama-3.3-70b-versatile' });
  assert.strictEqual(readConfig().provider, 'groq');
  assert.deepStrictEqual(readConfig().web.port, 4317);
  setSecret('GROQ_API_KEY', 'gsk_abcdef123456');
  assert.strictEqual(getSecret('GROQ_API_KEY'), 'gsk_abcdef123456');
  assert.ok(maskSecret('gsk_abcdef123456').includes('••'));
});

test('provider registry has groq/openrouter and defaults', () => {
  assert.ok(PROVIDERS.groq.baseUrl.includes('groq.com'));
  assert.strictEqual(PROVIDERS.groq.keyEnv, 'GROQ_API_KEY');
  assert.ok(recommendedModel('groq'));
  assert.strictEqual(recommendedModel('custom'), null);
});

test('file tools: write, read, edit, list, search', async () => {
  const ctx = { cwd: tmp, approve: async () => true, askUser: async () => 'x' };
  const w = await tools.execute('write_file', { path: 'src/a.js', content: 'const a = 1;\n' }, ctx);
  assert.strictEqual(w.ok, true);
  assert.ok(fs.existsSync(path.join(tmp, 'src/a.js')));

  const r = await tools.execute('read_file', { path: 'src/a.js' }, ctx);
  assert.match(r.content, /const a = 1/);

  const e = await tools.execute('edit_file', { path: 'src/a.js', old_string: '1', new_string: '2' }, ctx);
  assert.strictEqual(e.replacements, 1);
  assert.match(fs.readFileSync(path.join(tmp, 'src/a.js'), 'utf8'), /const a = 2/);

  const l = await tools.execute('list_files', { path: '.', all: true }, ctx);
  assert.ok(l.entries.includes('src'));

  const s = await tools.execute('search', { pattern: 'const a', path: tmp }, ctx);
  assert.match(s.matches, /a\.js/);
});

test('edit_file rejects ambiguous and missing matches', async () => {
  const ctx = { cwd: tmp, approve: async () => true };
  await tools.execute('write_file', { path: 'dup.txt', content: 'x x x' }, ctx);
  const r1 = await tools.execute('edit_file', { path: 'dup.txt', old_string: 'x', new_string: 'y' }, ctx);
  assert.strictEqual(r1.ok, false);
  const r2 = await tools.execute('edit_file', { path: 'dup.txt', old_string: 'zzz', new_string: 'y' }, ctx);
  assert.strictEqual(r2.ok, false);
});

test('shell runs and dangerous patterns are detected', async () => {
  const ctx = { cwd: tmp, approve: async () => true };
  const r = await tools.execute('shell', { command: 'echo hello-reo' }, ctx);
  assert.strictEqual(r.exitCode, 0);
  assert.match(r.stdout, /hello-reo/);

  assert.strictEqual(tools.isDangerous('rm -rf /'), true);
  assert.strictEqual(tools.isDangerous('rm -rf ./dist'), false);
  assert.strictEqual(tools.isDangerous('mkfs.ext4 /dev/sdb1'), true);

  let asked = false;
  const denied = await tools.execute('shell', { command: 'shutdown now' }, {
    cwd: tmp,
    approve: async () => {
      asked = true;
      return false;
    },
  });
  assert.strictEqual(asked, true);
  assert.strictEqual(denied.ok, false);
});

test('background server lifecycle', async () => {
  const ctx = { cwd: tmp, approve: async () => true };
  const s = await tools.execute('start_server', { command: 'sleep 30', name: 'sleeper' }, ctx);
  assert.strictEqual(s.ok, true);
  const list = await tools.execute('list_processes', {}, ctx);
  assert.ok(list.count >= 1);
  const stop = await tools.execute('stop_process', { id: s.id }, ctx);
  assert.strictEqual(stop.ok, true);
});

test('history is sanitized for the wire', () => {
  const msgs = sanitizeHistory([
    { role: 'user', content: 'hi', extra: 1 },
    { role: 'assistant', content: null, tool_calls: [{ id: '1' }] },
  ]);
  assert.strictEqual(msgs[0].extra, undefined);
  assert.ok(msgs[1].tool_calls);
});

test('system prompt describes the machine', () => {
  const p = buildSystemPrompt({ cwd: tmp });
  assert.match(p, /Reo Code/);
  assert.match(p, /share_port|pinggy/);
});

test('openai tool schemas are well-formed', () => {
  const schemas = tools.toOpenAITools();
  assert.ok(schemas.length >= 10);
  for (const s of schemas) {
    assert.strictEqual(s.type, 'function');
    assert.ok(s.function.name && s.function.description);
    assert.strictEqual(s.function.parameters.type, 'object');
  }
  const names = schemas.map((s) => s.function.name);
  for (const n of ['read_file', 'write_file', 'edit_file', 'shell', 'start_server', 'share_port']) {
    assert.ok(names.includes(n), 'missing ' + n);
  }
});

test('rememberModel / lastGoodModel survive restarts', () => {
  const { rememberModel, lastGoodModel } = require('../src/config');
  rememberModel('groq', 'openai/gpt-oss-120b');
  assert.strictEqual(lastGoodModel('groq'), 'openai/gpt-oss-120b');
  assert.strictEqual(lastGoodModel('nope'), null);
});

test('groq curated list no longer ships the retired llama-3.1 id', () => {
  const ids = PROVIDERS.groq.models.map((m) => m.id);
  assert.ok(!ids.includes('llama-3.1-8b-instant'), 'retired id should be gone');
  assert.ok(ids.includes('openai/gpt-oss-120b'));
});
