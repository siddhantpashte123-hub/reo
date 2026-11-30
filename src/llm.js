'use strict';
/**
 * Reo Code — LLM client (OpenAI-compatible /chat/completions)
 * Supports streaming with tool calls, retries, and clear error messages.
 */

const { getProvider, ORDER, recommendedModel } = require('./providers');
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

/** Best-effort: which provider does this model id belong to? null = unknown. */
function modelProvider(model) {
  const id = normalizeModelId(model).toLowerCase();
  if (!id) return null;
  if (/^gemini[-.]|^gemma-\d|^models\//.test(id)) return 'gemini';
  // groq's own ids are namespaced too (openai/gpt-oss-120b) — check first
  if (/^(openai\/gpt-oss|llama-3\.[0-9])/.test(id) || id === 'gemma2-9b-it') return 'groq';
  if (/^(qwen|deepseek|meta-llama|google\/gemma|anthropic\/|mistralai\/|openai\/gpt-4)/.test(id) && id.includes('/')) return 'openrouter';
  if (/^gpt-oss/.test(id)) return 'groq';
  if (/^(gpt-[0-9]|o[0-9](-|$))/.test(id)) return 'openai';
  return null;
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
    const others = ORDER.filter((id) => id !== providerId && getProvider(id)?.keyEnv && getSecret(getProvider(id).keyEnv));
    throw new ReoError(`No API key saved for ${provider.label} (${provider.keyEnv}).`, {
      hint:
        `Your config points at ${provider.label}, but its key is missing — providers answer that with HTTP 401.\n` +
        `Fastest fix: reo connect  (paste a key, everything re-syncs)` +
        (others.length ? `\nOr switch to a provider you do have: reo connect --provider ${others[0]}` : ''),
      code: 'no_key',
    });
  }
  if (!model) {
    throw new ReoError('No model selected.', { hint: 'Run `reo setup` and choose a model.' });
  }
  if (!baseUrl) {
    throw new ReoError('No base URL for this provider.', { hint: 'Run `reo setup` and set a base URL.' });
  }

  // "provider openrouter + model gemini-flash-latest" is never right: it sends
  // a Google model id to OpenRouter with whatever key is around.
  const home = modelProvider(model);
  if (home && home !== providerId && providerId !== 'custom' && !overrides.model) {
    throw new ReoError(`Model "${model}" belongs to ${getProvider(home).label}, but your provider is ${provider.label}.`, {
      hint:
        `Fix it with one command: reo connect   (or reo model <id from \`reo models\`>)\n` +
        `A ${provider.label} model would look like: ${recommendedModel(providerId) || 'one from `reo models`'}`,
      code: 'provider_mismatch',
    });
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
  // 413 / "request too large for model X" — the classic Groq guard-model trap
  if (status === 413 || /request too large|tokens per minute|TPM/i.test(said)) {
    return new ReoError(`Too big for this model (HTTP ${status}).`, {
      hint:
        `"${model || 'this model'}" has a small per-minute token budget (guard/small models do).\n` +
        'Smaller task, or switch model: /model openai/gpt-oss-120b  (or Gemini: reo connect)',
      status,
      code: 'request_too_large',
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

/** Nothing should hang forever. These bound every outbound provider call. */
const envMs = (k, d) => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && v > 0 ? v : d;
};
const TIMEOUTS = {
  models: envMs('REO_TIMEOUT_MODELS', 15000), // /models listing
  ping: envMs('REO_TIMEOUT_PING', 20000), // verify-connection health check
  request: envMs('REO_TIMEOUT_REQUEST', 30000), // time to first byte of a reply
  idle: envMs('REO_TIMEOUT_IDLE', 40000), // silence tolerated between SSE events
  total: envMs('REO_TIMEOUT_TOTAL', 600000), // hard cap on one streamed turn
};

class TimeoutError extends Error {
  constructor(message, { ms, code = 'timeout' } = {}) {
    super(message);
    this.name = 'TimeoutError';
    this.ms = ms;
    this.code = code;
  }
}

/**
 * A stream that goes quiet is the classic "it is stuck" hang: the socket is
 * open, so fetch's timeout never fires. Wrap the reader and abort on silence.
 */
function withIdleWatchdog(response, ms = TIMEOUTS.idle) {
  if (!response.body) return response;
  const reader = response.body.getReader();
  let stall = null;
  return {
    getReader() {
      return {
        async read() {
          if (stall) throw stall;
          let timer;
          const idle = new Promise((_, reject) => {
            timer = setTimeout(() => {
              // cancel() would resolve the pending read with {done:true} and hide
              // the stall, so close the socket *after* we have thrown
              reject(new TimeoutError(`stream went quiet for ${Math.round(ms / 1000)}s`, { ms }));
            }, ms);
            if (timer.unref) timer.unref();
          });
          let chunk;
          try {
            chunk = await Promise.race([reader.read(), idle]);
          } catch (err) {
            stall = err;
            stall.stalled = true;
            setImmediate(() => reader.cancel(err).catch(() => {}));
            throw stall;
          } finally {
            clearTimeout(timer);
          }
          return chunk;
        },
        cancel: (reason) => reader.cancel(reason),
        releaseLock: () => reader.releaseLock?.(),
      };
    },
    get abandoned() {
      return !!stall;
    },
  };
}

/** fetch + caller signal + timeout, keeping the abort reason. */
function fetchTimed(url, opts = {}, ms = TIMEOUTS.request) {
  const ctl = new AbortController();
  const onAbort = () => ctl.abort(opts.signal?.reason);
  if (opts.signal) {
    if (opts.signal.aborted) onAbort();
    else opts.signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => ctl.abort(new TimeoutError(`no response within ${Math.round(ms / 1000)}s`, { ms })), ms);
  if (timer.unref) timer.unref();
  return fetch(url, { ...opts, signal: ctl.signal }).finally(() => {
    clearTimeout(timer);
    opts.signal?.removeEventListener?.('abort', onAbort);
  });
}

/** Nothing should hang forever. These bound every outbound provider call. */

/** How long to wait before retrying: provider's retry-after, else backoff+jitter. */
/** Ceiling for a rate-limit wait: long enough to help, short enough to stay usable. */
const MAX_RATE_WAIT = 15;

function pickWait(err, attempt) {
  const asked = Number(err && err.retryAfter);
  const jitter = Math.random() * 1.5;
  if (Number.isFinite(asked) && asked > 0) {
    // honour the provider, but don't freeze the turn for a whole minute
    return Math.min(asked + 1, MAX_RATE_WAIT);
  }
  // 3s, 6s, 12s — plus jitter so parallel retries don't sync up
  return Math.min(2 ** attempt + jitter, MAX_RATE_WAIT);
}

/** Very small SSE line reader over a fetch Response body stream. */
async function* sseEvents(response) {
  const reader = (response.body || response).getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    let chunk;
    try {
      chunk = await reader.read();
    } catch (err) {
      if (err?.code === 'timeout' || err?.name === 'TimeoutError') throw err;
      throw err;
    }
    const { done, value } = chunk;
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
  maxRateRetries = 3, // callers with a fallback key pass 0 and switch instead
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
  let emitted = false;
  while (attempt <= maxRetries) {
    try {
      const res = await fetchTimed(`${client.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: buildHeaders(client),
        body: JSON.stringify(body),
        signal,
      }, TIMEOUTS.request);

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        const err = explainHttpError(res.status, text, {
          model: client.model,
          providerLabel: client.provider.label,
          retryAfter: res.headers.get('retry-after') || res.headers.get('x-ratelimit-reset-requests'),
        });
        const isQuota = err.code === 'rate_limit';
        const budget = isQuota ? maxRateRetries : maxRetries;
        if (err.retryable && attempt < budget) {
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
      emitted = false;
      let finishReason = null;
      let usage = null;

      const stream = withIdleWatchdog(res, TIMEOUTS.idle);
      for await (const evt of sseEvents(stream)) {
        if (evt.usage) usage = evt.usage;
        const choice = evt.choices && evt.choices[0];
        if (!choice) continue;
        const delta = choice.delta || {};
        if (choice.finish_reason) finishReason = choice.finish_reason;

        const reasoning = delta.reasoning || delta.reasoning_content;
        if (reasoning && onReasoning) onReasoning(reasoning);

        if (delta.content) {
          text += delta.content;
          emitted = true;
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
      if (err.name === 'AbortError') {
        if (signal?.aborted) throw err;
        throw timeoutError(err, 'The reply stream', TIMEOUTS.idle);
      }
      if (err.code === 'timeout' || err.name === 'TimeoutError') {
        const label = err.stalled ? 'The reply' : client.provider.label;
        const e = timeoutError(err, label, err.ms || TIMEOUTS.request);
        if (err.stalled) {
          e.message = `Reply stalled — no data for ${Math.round((err.ms || TIMEOUTS.idle) / 1000)}s.`;
          e.hint =
            'The provider stopped sending mid-reply (overloaded or a dropped connection).\n' +
            'Re-run the turn, or switch model: /model gemini-flash-lite-latest';
        }
        // never re-send a reply the user already half-saw: fail cleanly instead
        if (err.stalled && emitted) throw e;
        // one retry is enough for timeouts — the user is already waiting
        const timeoutRetries = Math.min(1, maxRetries);
        if (attempt < timeoutRetries) {
          attempt++;
          if (onRetry) onRetry({ attempt, waitSec: 2 ** attempt, error: e });
          await sleep(2 ** attempt * 250);
          continue;
        }
        throw e;
      }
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
async function chatOnce({ messages, client, maxTokens = 256, signal, timeoutMs = TIMEOUTS.ping }) {
  const res = await fetchTimed(`${client.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: buildHeaders(client),
    body: JSON.stringify({
      model: client.model,
      messages,
      stream: false,
      ...(/^o\d/.test(client.model) ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
    }),
    signal,
  }, timeoutMs);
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

function timeoutError(err, label, ms) {
  return new ReoError(`${label} did not respond within ${Math.round(ms / 1000)}s.`, {
    hint:
      'Either the network path to the provider is blocked, or it is overloaded.\n' +
      'Try again in a minute, or switch with `/model` (e.g. gemini-flash-lite-latest).',
    code: 'timeout',
    retryable: true,
    detail: err?.message,
  });
}

function timeoutError(err, label, ms) {
  return new ReoError(`${label} did not respond within ${Math.round(ms / 1000)}s.`, {
    hint:
      'Either the network path to the provider is blocked, or it is overloaded.\n' +
      'Try again in a minute, or switch with `/model` (e.g. gemini-flash-lite-latest).',
    code: 'timeout',
    retryable: true,
    detail: err?.message,
  });
}

async function ping(client) {
  const started = Date.now();
  let out;
  try {
    out = await chatOnce({
      client,
      maxTokens: 8,
      timeoutMs: TIMEOUTS.ping,
      messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
    });
  } catch (err) {
    if (err instanceof ReoError) throw err;
    if (err?.code === 'timeout' || err?.name === 'TimeoutError' || err?.cause?.code === 'timeout') {
      throw timeoutError(err, client.provider.label, TIMEOUTS.ping);
    }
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

/**
 * Ask the provider for its model list, keeping the *reason* when it fails so
 * `reo connect` can tell "wrong key" from "network blocked".
 */
async function probeModels(client) {
  try {
    const res = await fetchTimed(`${client.baseUrl}/models`, { headers: buildHeaders(client) }, TIMEOUTS.models);
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const err = explainHttpError(res.status, text, {
        model: client.model,
        providerLabel: client.provider?.label || 'provider',
      });
      return {
        ok: false,
        models: [],
        error: { status: res.status, code: err.code || (res.status === 401 || res.status === 403 ? 'invalid_key' : null), message: err.message, detail: err.detail },
      };
    }
    const json = await res.json();
    const arr = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [];
    // OpenAI-compat -> {data:[{id}]}; native Gemini -> {models:[{name}]}
    const ids = arr.map((m) => (typeof m === 'string' ? m : m.id || m.name)).filter(Boolean);
    const models = toChatModels(ids);
    if (!models.length) return { ok: false, models: [], error: { code: 'empty', message: 'the key listed no usable chat models' } };
    return { ok: true, models };
  } catch (err) {
    if (err?.code === 'timeout') {
      return { ok: false, models: [], error: { code: 'timeout', message: `no answer within ${Math.round(TIMEOUTS.models / 1000)}s` } };
    }
    const cause = err?.cause?.code || err?.code || err?.message || 'unknown';
    return { ok: false, models: [], error: { code: 'network', message: `cannot reach ${client.baseUrl} (${cause})` } };
  }
}

/** Try the provider's /models endpoint; [] when it fails. */
async function listRemoteModels(client) {
  const r = await probeModels(client);
  return r.ok ? r.models : [];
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
  MAX_RATE_WAIT,
  TIMEOUTS,
  TimeoutError,
  withIdleWatchdog,
  fetchTimed,
  TIMEOUTS,
  TimeoutError,
  withIdleWatchdog,
  fetchTimed,
  normalizeModelId,
  modelProvider,
  rankModelCandidates,
  findVerifiedModel,
  pickWait,
  resolveClient,
  streamChat,
  chatOnce,
  ping,
  listRemoteModels,
  probeModels,
  pickWorkingModel,
  providerMessage,
  ReoError,
  explainHttpError,
};
