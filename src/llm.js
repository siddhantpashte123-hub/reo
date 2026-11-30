'use strict';
/**
 * Reo Code — LLM client (OpenAI-compatible /chat/completions)
 * Supports streaming with tool calls, retries, and clear error messages.
 */

const { getProvider } = require('./providers');
const { readConfig, getSecret } = require('./config');
const { VERSION } = require('./version');

class ReoError extends Error {
  constructor(message, { hint, status, retryable = false } = {}) {
    super(message);
    this.name = 'ReoError';
    this.hint = hint;
    this.status = status;
    this.retryable = retryable;
  }
}

function resolveClient(overrides = {}) {
  const cfg = readConfig();
  const providerId = overrides.provider || cfg.provider;
  const provider = getProvider(providerId);
  if (!provider) {
    throw new ReoError('No API provider configured.', {
      hint: 'Run `reo setup` to pick a provider and paste your API key.',
    });
  }
  const apiKey =
    overrides.apiKey ||
    getSecret(provider.keyEnv) ||
    (cfg.apiKey && cfg.apiKey);
  const baseUrl = overrides.baseUrl || cfg.baseUrl || provider.baseUrl;
  const model = overrides.model || cfg.model || '';

  if (!apiKey && providerId !== 'custom') {
    throw new ReoError(`Missing API key for ${provider.label}.`, {
      hint: `Run \`reo setup\` again, or export ${provider.keyEnv}="..."`,
    });
  }
  if (!model) {
    throw new ReoError('No model selected.', { hint: 'Run `reo setup` and choose a model.' });
  }
  if (!baseUrl) {
    throw new ReoError('No base URL for this provider.', { hint: 'Run `reo setup` and set a base URL.' });
  }

  return {
    providerId,
    provider,
    apiKey,
    baseUrl: baseUrl.replace(/\/$/, ''),
    model,
    temperature: overrides.temperature ?? cfg.agent.temperature,
    maxTokens: overrides.maxTokens ?? cfg.agent.maxTokens,
  };
}

function buildHeaders(client) {
  const h = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${client.apiKey || 'none'}`,
    'User-Agent': `reo-code/${VERSION}`,
  };
  if (client.provider.headers) Object.assign(h, client.provider.headers);
  return h;
}

function explainHttpError(status, body) {
  const snippet = (body || '').toString().slice(0, 400);
  if (status === 401 || status === 403) {
    return new ReoError(`Provider rejected your API key (HTTP ${status}).`, {
      hint: 'The key may be wrong, expired or missing permissions. Run `reo setup --reset`.',
      status,
    });
  }
  if (status === 404) {
    return new ReoError('Model or endpoint not found (HTTP 404).', {
      hint: 'Check the model id / base URL. Run `reo setup` to change them.',
      status,
    });
  }
  if (status === 429) {
    return new ReoError('Rate limit hit (HTTP 429).', {
      hint: 'Free tiers throttle. Wait a few seconds, switch model, or add billing at your provider.',
      status,
      retryable: true,
    });
  }
  if (status >= 500) {
    return new ReoError(`Provider is having trouble (HTTP ${status}).`, {
      hint: 'This is on the provider side — retrying usually works.',
      status,
      retryable: true,
    });
  }
  return new ReoError(`Request failed (HTTP ${status}): ${snippet}`, { status });
}

/** Very small SSE line reader over a fetch Response body stream. */
async function* sseEvents(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx).replace(/\r$/, '');
      buffer = buffer.slice(idx + 1);
      if (!line || line.startsWith(':')) continue;
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      try {
        yield JSON.parse(data);
      } catch {
        /* ignore malformed keepalive */
      }
    }
  }
}

/**
 * Stream a chat completion.
 * onDelta(text), onToolCallDelta(index, {id, name, argumentsChunk})
 * Returns { text, toolCalls: [{id, type:'function', function:{name, arguments}}], usage, finishReason }
 */
async function streamChat({ messages, tools, client, signal, onDelta, onReasoning, onToolCallDelta, maxRetries = 3 }) {
  const body = {
    model: client.model,
    messages,
    stream: true,
    temperature: client.temperature,
  };
  // OpenAI reasoning models reject max_tokens; Groq + others want it.
  if (/^o\d/.test(client.model)) body.max_completion_tokens = client.maxTokens;
  else body.max_tokens = client.maxTokens;
  if (tools && tools.length) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  let attempt = 0;
  let lastErr;
  while (attempt <= maxRetries) {
    try {
      const res = await fetch(`${client.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: buildHeaders(client),
        body: JSON.stringify(body),
        signal,
      });

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        const err = explainHttpError(res.status, text);
        if (err.retryable && attempt < maxRetries) {
          attempt++;
          await sleep(600 * attempt);
          continue;
        }
        throw err;
      }

      const toolCalls = [];
      let text = '';
      let finishReason = null;
      let usage = null;

      for await (const evt of sseEvents(res)) {
        if (evt.usage) usage = evt.usage;
        const choice = evt.choices && evt.choices[0];
        if (!choice) continue;
        const delta = choice.delta || {};
        if (choice.finish_reason) finishReason = choice.finish_reason;

        const reasoning = delta.reasoning || delta.reasoning_content;
        if (reasoning && onReasoning) onReasoning(reasoning);

        if (delta.content) {
          text += delta.content;
          if (onDelta) onDelta(delta.content);
        }
        if (delta.tool_calls) {
          for (const tc of delta.tool_calls) {
            const i = tc.index ?? 0;
            if (!toolCalls[i]) toolCalls[i] = { id: '', type: 'function', function: { name: '', arguments: '' } };
            const slot = toolCalls[i];
            if (tc.id) slot.id = tc.id;
            if (tc.function) {
              if (tc.function.name) slot.function.name += tc.function.name;
              if (tc.function.arguments) slot.function.arguments += tc.function.arguments;
            }
            if (onToolCallDelta) onToolCallDelta(i, tc);
          }
        }
      }

      const cleaned = toolCalls.filter(Boolean).map((t, i) => ({
        id: t.id || `call_${Date.now()}_${i}`,
        type: 'function',
        function: { name: t.function.name, arguments: t.function.arguments || '{}' },
      }));
      return { text, toolCalls: cleaned, usage, finishReason };
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      if (err instanceof ReoError) throw err;
      lastErr = err;
      if (attempt < maxRetries) {
        attempt++;
        await sleep(800 * attempt);
        continue;
      }
      throw new ReoError(`Network error talking to ${client.provider.label}: ${err.message}`, {
        hint: 'Check the VPS can reach the internet (curl -I ' + client.baseUrl + ').',
      });
    }
  }
  throw lastErr;
}

/** Non-streaming helper used for titles, summaries and health checks. */
async function chatOnce({ messages, client, maxTokens = 256, signal }) {
  const res = await fetch(`${client.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: buildHeaders(client),
    body: JSON.stringify({
      model: client.model,
      messages,
      stream: false,
      ...(/^o\d/.test(client.model) ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
    }),
    signal,
  });
  if (!res.ok) throw explainHttpError(res.status, await res.text().catch(() => ''));
  const raw = await res.text();
  try {
    const json = JSON.parse(raw);
    return json.choices?.[0]?.message?.content || '';
  } catch {
    if (raw.includes('data:')) {
      throw new ReoError('Provider returned a streaming response where a plain one was expected.', {
        hint: 'Check the base URL — it should point at the OpenAI-compatible /v1 root of your provider.',
      });
    }
    throw new ReoError('Provider returned an unexpected (non-JSON) response.', {
      hint: 'Check the base URL and that this model exists. Raw: ' + raw.slice(0, 160),
    });
  }
}

async function ping(client) {
  const started = Date.now();
  const out = await chatOnce({
    client,
    maxTokens: 8,
    messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
  });
  return { ok: true, ms: Date.now() - started, sample: out.trim().slice(0, 40) };
}

/** Try the provider's /models endpoint; fall back to the built-in list. */
async function listRemoteModels(client) {
  try {
    const res = await fetch(`${client.baseUrl}/models`, { headers: buildHeaders(client) });
    if (!res.ok) throw new Error(String(res.status));
    const json = await res.json();
    const arr = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [];
    return arr.map((m) => (typeof m === 'string' ? m : m.id)).filter(Boolean);
  } catch {
    return [];
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { resolveClient, streamChat, chatOnce, ping, listRemoteModels, ReoError, explainHttpError };
