'use strict';
/**
 * Reo Code — LLM client (OpenAI-compatible /chat/completions)
 * Supports streaming with tool calls, retries, and clear error messages.
 */

const { getProvider } = require('./providers');
const { readConfig, getSecret } = require('./config');
const { VERSION } = require('./version');
const { normalizeModelId, toChatModels, isChatModel } = require('./models');

class ReoError extends Error {
  constructor(message, { hint, status, retryable = false, code, detail, retryAfter } = {}) {
    super(message);
    this.name = 'ReoError';
    this.hint = hint;
    this.status = status;
    this.retryable = retryable;
    this.code = code; // 'model_not_found' | 'bad_base_url' | 'rate_limit' | ...
    this.detail = detail; // provider's own words
    this.retryAfter = retryAfter ?? null; // seconds the provider asked us to wait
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
  const model = normalizeModelId(overrides.model || cfg.model || '');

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

/** Pull the provider's own human message out of an error body. */
function providerMessage(body) {
  const raw = (body || '').toString();
  try {
    const j = JSON.parse(raw);
    const m =
      j?.error?.message ||
      j?.error?.error ||
      j?.message ||
      j?.detail ||
      (Array.isArray(j?.errors) ? j.errors[0]?.message : null);
    if (m) return String(m);
  } catch {
    /* not json */
  }
  const cleaned = raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, 300);
}

function explainHttpError(status, body, ctx = {}) {
  const snippet = (body || '').toString().slice(0, 400);
  const said = providerMessage(body);
  const model = ctx.model;
  const providerLabel = ctx.providerLabel || 'the provider';

  if (status === 401 || status === 403) {
    return new ReoError(`Provider rejected your API key (HTTP ${status}).`, {
      hint: 'The key may be wrong, expired or missing permissions. Run `reo setup --reset`.',
      status,
      detail: said,
    });
  }
  if (status === 404) {
    const modelish = /model|not found in|does not exist|decommission|deprecat|retire|no longer/i.test(said + ' ' + snippet);
    if (modelish) {
      return new ReoError(
        `Model "${model || '?'}" is not available at ${providerLabel} (HTTP 404).`,
        {
          hint:
            'That model id no longer exists (providers retire models often).\n' +
            'Run `reo models` to list the ids your key can use, then `reo model <id>`.',
          status,
          code: 'model_not_found',
          detail: said,
        }
      );
    }
    return new ReoError('Endpoint not found (HTTP 404).', {
      hint:
        'Your base URL looks wrong — it should end with /v1 (e.g. https://api.groq.com/openai/v1).\n' +
        'Check with `reo doctor`, or re-run `reo setup`.',
      status,
      code: 'bad_base_url',
      detail: said,
    });
  }
  if (status === 429) {
    const retryAfter = Number(ctx.retryAfter);
    const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.ceil(retryAfter) : null;
    const err = new ReoError(
      wait ? `Rate limit hit (HTTP 429) — provider wants ${wait}s.` : 'Rate limit hit (HTTP 429).',
      {
        hint:
          'Free tiers throttle per minute AND per day (Groq: 8K tokens/min, 200K/day).\n' +
          'Smaller tasks, a smaller model, or another provider (Gemini free tier) fixes it.\n' +
          'Tip: `reo setup` → Google Gemini (1,500 requests/day, free).',
        status,
        retryable: true,
        code: 'rate_limit',
        detail: said || undefined,
        retryAfter: wait,
      }
    );
    return err;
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

// Longest we will sit and wait for a provider before handing control back.
const MAX_AUTO_WAIT = 65; // seconds

/** How long to wait before retrying: provider's retry-after, else backoff+jitter. */
function pickWait(err, attempt) {
  const asked = Number(err && err.retryAfter);
  const jitter = Math.random() * 1.5;
  if (Number.isFinite(asked) && asked > 0) return Math.min(asked + 1, MAX_AUTO_WAIT);
  return Math.min(2 ** attempt + jitter, 20);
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
async function streamChat({
  messages,
  tools,
  client,
  signal,
  onDelta,
  onReasoning,
  onToolCallDelta,
  onRetry,
  maxRetries = 3,
}) {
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
        const err = explainHttpError(res.status, text, {
          model: client.model,
          providerLabel: client.provider.label,
          retryAfter: res.headers.get('retry-after') || res.headers.get('x-ratelimit-reset-requests'),
        });
        if (err.retryable && attempt < maxRetries) {
          attempt++;
          const waitSec = pickWait(err, attempt);
          if (waitSec > MAX_AUTO_WAIT) throw err; // too long to sit silently
          if (onRetry) onRetry({ attempt, waitSec, error: err });
          await sleep(waitSec * 1000);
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
  if (!res.ok) {
    throw explainHttpError(res.status, await res.text().catch(() => ''), {
      model: client.model,
      providerLabel: client.provider.label,
    });
  }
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
  let out;
  try {
    out = await chatOnce({
    client,
    maxTokens: 8,
      messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
    });
  } catch (err) {
    if (err instanceof ReoError) throw err;
    const cause = err?.cause?.code || err?.code || err?.message || 'unknown';
    throw new ReoError(`Cannot reach ${client.provider.label} (${client.baseUrl}).`, {
      hint:
        'Network problem, wrong base URL, or a proxy/firewall blocking outbound 443.\n' +
        'Test it with: curl -sI ' + client.baseUrl + '/models',
      code: 'network',
      detail: String(cause),
    });
  }
  return { ok: true, ms: Date.now() - started, sample: out.trim().slice(0, 40) };
}

/** Try the provider's /models endpoint; fall back to the built-in list. */
async function listRemoteModels(client) {
  try {
    const res = await fetch(`${client.baseUrl}/models`, { headers: buildHeaders(client) });
    if (!res.ok) throw new Error(String(res.status));
    const json = await res.json();
    const arr = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [];
    const ids = arr.map((m) => (typeof m === 'string' ? m : m.id)).filter(Boolean);
    return toChatModels(ids);
  } catch {
    return [];
  }
}

/**
 * Some providers reject ids they just told us about, or expose sub-ids that
 * aren't usable in /chat/completions. Drop the ones that can't work, in order
 * of likelihood, so auto-heal doesn't burn its retries on doomed ids.
 */
function rankModelCandidates(available, { prefer } = {}) {
  const list = toChatModels(available);
  if (prefer) {
    const exact = list.find((id) => id.toLowerCase() === String(prefer).toLowerCase());
    if (exact) return [exact, ...list.filter((id) => id !== exact)];
  }
  return list;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Find a working model on this account: prefer the provider's curated list,
 * then whatever /models says exists. Returns { model, source, available }.
 */
async function pickWorkingModel(client, { prefer } = {}) {
  const raw = await listRemoteModels(client);
  const available = rankModelCandidates(raw, { prefer });
  const lower = available.map((m) => m.toLowerCase());
  const has = (id) => lower.includes(normalizeModelId(id).toLowerCase());

  if (prefer && has(prefer)) return { model: normalizeModelId(prefer), available, source: 'preferred' };

  const curated = (client.provider.models || []).filter((m) => m.id !== 'custom');
  const exact = curated.filter((m) => has(m.id));
  if (exact.length) return { model: normalizeModelId(exact[0].id), available, source: 'curated' };

  // fuzzy: same family as what the user picked (llama-3.3 -> llama)
  const family = (prefer || client.model || '').split(/[-/:]/)[0].toLowerCase();
  const fuzzy = available.find((m) => family && m.toLowerCase().includes(family));
  if (fuzzy) return { model: fuzzy, available, source: 'family' };

  if (available.length) return { model: available[0], available, source: 'first' };
  return { model: null, available, source: 'none' };
}

/**
 * Ask the provider which ids work by actually calling chat on them.
 * Returns the first that answers, so we never save a doomed model.
 */
async function findVerifiedModel(client, { prefer, limit = 3 } = {}) {
  const ranked = rankModelCandidates(await listRemoteModels(client), { prefer });
  if (!ranked.length) return { model: null, tried: [], available: [] };
  const tried = [];
  for (const id of ranked.slice(0, limit)) {
    try {
      await chatOnce({ client: { ...client, model: id }, messages: [{ role: 'user', content: 'ping' }], maxTokens: 4 });
      return { model: id, tried, available: ranked, verified: true };
    } catch (e) {
      tried.push({ id, error: e.message, status: e.status, code: e.code });
      // auth/network problems won't be fixed by another model
      if (e.status === 401 || e.status === 403 || e.code === 'network') break;
    }
  }
  return { model: null, tried, available: ranked };
}

module.exports = {
  MAX_AUTO_WAIT,
  normalizeModelId,
  rankModelCandidates,
  findVerifiedModel,
  pickWait,
  resolveClient,
  streamChat,
  chatOnce,
  ping,
  listRemoteModels,
  pickWorkingModel,
  providerMessage,
  ReoError,
  explainHttpError,
};
