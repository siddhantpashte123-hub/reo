'use strict';
/**
 * Zero-question setup: paste a key, everything else is figured out.
 *
 *   reo connect              # asks only for the key
 *   reo connect AIza…        # nothing asked at all
 *
 * The provider is recognised from the key's shape (Gemini AQ.…/AIza…, Groq
 * gsk_…, OpenRouter sk-or-…, OpenAI sk-…). If the shape is unknown we just try
 * them: the first one whose /models endpoint accepts the key wins. The model is
 * then verified with a real chat call, so what gets saved always works.
 */

const { PROVIDERS, ORDER, getProvider, recommendedModel } = require('./providers');
const { updateConfig, setSecret, rememberModel, lastGoodModel, readConfig, writeConfig, DEFAULT_CONFIG, deepMerge } = require('./config');
const { probeModels, findVerifiedModel, normalizeModelId } = require('./llm');

/** Key-shape → provider. Order matters: sk-or- before sk-. */
const SIGNATURES = [
  { id: 'groq', test: (k) => /^gsk_[A-Za-z0-9]{20,}/.test(k) },
  { id: 'openrouter', test: (k) => /^sk-or-[A-Za-z0-9-]{10,}/.test(k) },
  { id: 'gemini', test: (k) => /^(AIza[A-Za-z0-9_-]{10,}|AQ\.[A-Za-z0-9_.-]{10,})/.test(k) },
  { id: 'openai', test: (k) => /^sk-(proj-)?[A-Za-z0-9_-]{20,}/.test(k) },
];

/** Which provider does this key belong to? null when we cannot tell. */
function detectProvider(rawKey) {
  const key = String(rawKey || '').trim();
  if (!key) return null;
  const hit = SIGNATURES.find((s) => s.test(key));
  return hit ? hit.id : null;
}

/** Provider ids worth trying, detected one first. */
function candidatesFor(rawKey, preferred) {
  const detected = detectProvider(rawKey);
  const list = [];
  const push = (id) => {
    if (id && PROVIDERS[id] && !list.includes(id)) list.push(id);
  };
  push(preferred);
  push(detected);
  for (const id of ORDER) push(id);
  // a custom endpoint is only meaningful with a base URL — without one it would
  // just probe an empty string
  return list.filter((id) => id !== 'custom' || !!(detectProvider(rawKey) && PROVIDERS[id]?.baseUrl));
}

/** Human reason for a failed probe. */
function probeReason(baseUrl, error = {}) {
  if (error.code === 'invalid_key' || error.status === 401 || error.status === 403) {
    return `key rejected (HTTP ${error.status || 401})`;
  }
  if (error.code === 'timeout') return error.message;
  if (error.code === 'network') return `cannot reach ${baseUrl}`;
  if (error.code === 'empty') return 'the key listed no chat models';
  return error.message || `HTTP ${error.status}`;
}

/**
 * @param {{apiKey:string, providerId?:string, model?:string, baseUrl?:string,
 *          onProgress?:(msg:string)=>void}} opts
 */
async function connect(opts = {}) {
  const apiKey = String(opts.apiKey || '').trim();
  if (!apiKey) throw Object.assign(new Error('No API key given.'), { code: 'no_key' });

  const progress = opts.onProgress || (() => {});
  const baseOverride = opts.baseUrl || process.env.REO_BASE_URL || '';
  const tried = [];
  const candidates = candidatesFor(apiKey, opts.providerId);
  const detected = detectProvider(apiKey);

  let chosen = null;
  for (const [index, id] of candidates.entries()) {
    const provider = getProvider(id);
    // a base override is meant for one provider (proxy, gateway, local model
    // server, tests) — apply it to the first candidate only, otherwise every
    // probe ends up hitting the same wrong URL
    const baseUrl = ((index === 0 && baseOverride) || provider.baseUrl || '').replace(/\/$/, '');
    const client = { providerId: id, provider, apiKey, baseUrl, model: 'probe' };
    progress(`checking ${provider.label}…`);
    const started = Date.now();
    const probe = await probeModels(client);
    const ms = Date.now() - started;

    if (probe.ok) {
      chosen = { providerId: id, provider, baseUrl, client, models: probe.models, ms, detected: id === detected };
      break;
    }

    const e = probe.error || {};
    tried.push({ id, label: provider.label, reason: probeReason(baseUrl, e), ms, status: e.status });
    // nothing is reachable at all — stop instead of blaming four providers.
    // For later candidates (the first one already told us something useful)
    // keep going and report the collected reasons instead.
    if (e.code === 'network' && index === 0) {
      const err = new Error(`Cannot reach ${provider.label} (${baseUrl}).`);
      err.code = 'network';
      err.tried = tried;
      err.hint =
        'The VPS could not open a connection: check DNS, firewall, or outbound 443.\n' +
        `Test it with: curl -sS -m 10 -o /dev/null -w "%{http_code}\\n" ${baseUrl}/models`;
      throw err;
    }
  }

  if (!chosen) {
    const err = new Error('Could not connect with this key to any provider.');
    err.code = 'connect_failed';
    err.tried = tried;
    err.hint =
      'Check the key is copied fully and that the provider account is active.\n' +
      'Force one explicitly: reo connect --provider gemini';
    throw err;
  }

  const prefer =
    (opts.model && normalizeModelId(opts.model)) ||
    lastGoodModel(chosen.providerId) ||
    recommendedModel(chosen.providerId) ||
    chosen.models[0];

  progress(`verifying ${prefer}…`);
  let found = await findVerifiedModel(chosen.client, { prefer, limit: 3 });

  // A 503 blip (or a slow first byte) during verify must not lose the
  // connection: wait for the provider to calm down and try once more.
  const transientOnly = (found.tried || []).every((t) => !t.status || t.status >= 500 || t.code === 'timeout' || String(t.error || '').includes('busy'));
  if (!found.model && transientOnly) {
    progress('provider busy — retrying verification once…');
    await new Promise((r) => setTimeout(r, 1500));
    found = await findVerifiedModel(chosen.client, { prefer, limit: 2 });
  }

  const model = found.model || prefer;

  setSecret(chosen.provider.keyEnv, apiKey);

  // A reconnect must not leave bits of the previous provider behind (the usual
  // symptom: provider=openrouter with a gemini model + no OpenRouter key ⇒ 401).
  const before = readConfig();
  const providerChanged = !!before.provider && before.provider !== chosen.providerId;
  if (providerChanged || opts.hard) {
    // write a clean config, keeping only user preferences/identity
    const fresh = deepMerge(JSON.parse(JSON.stringify(DEFAULT_CONFIG)), {
      name: before.name,
      agent: before.agent,
      web: before.web,
    });
    fresh.provider = chosen.providerId;
    fresh.model = model;
    fresh.baseUrl = chosen.baseUrl;
    writeConfig(fresh);
  } else {
    updateConfig({ provider: chosen.providerId, model, baseUrl: chosen.baseUrl });
  }
  rememberModel(chosen.providerId, model);

  return {
    ok: true,
    providerId: chosen.providerId,
    provider: chosen.provider,
    model,
    baseUrl: chosen.baseUrl,
    verified: !!found.model,
    // the key and endpoint are good, only the model could not be confirmed yet
    pendingVerify: !found.model && transientOnly,
    ms: chosen.ms,
    models: chosen.models.length,
    detected: chosen.detected,
    providerChanged,
    tried,
  };
}

module.exports = { connect, detectProvider, candidatesFor, probeReason, SIGNATURES };
