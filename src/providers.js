'use strict';
/**
 * Reo Code — provider registry
 * Groq, Google Gemini, OpenRouter, OpenAI and any OpenAI-compatible endpoint
 * share one chat-completions wire format, so one client serves them all.
 * All of them have a free tier — Gemini's is the most generous for agents.
 */

const PROVIDERS = {
  groq: {
    id: 'groq',
    label: 'Groq',
    tagline: 'Fastest inference. Generous free tier.',
    baseUrl: 'https://api.groq.com/openai/v1',
    keyEnv: 'GROQ_API_KEY',
    keyHint: 'Get a free key at console.groq.com/keys',
    keyPrefix: 'gsk_',
    docs: 'https://console.groq.com/keys',
    supportsTools: true,
    // NOTE: providers retire model ids often (Groq removed the old
    // llama-3.x family). Anything here is only a hint — `reo models` always
    // asks the live API, and a 404 auto-falls back to a working id.
    models: [
      { id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B', recommended: true },
      { id: 'openai/gpt-oss-20b', label: 'GPT-OSS 20B (fast)' },
      { id: 'moonshotai/kimi-k2-instruct', label: 'Kimi K2 Instruct' },
      { id: 'qwen/qwen3-32b', label: 'Qwen 3 32B' },
      { id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B (if still available)' },
      { id: 'custom', label: 'Other — type any model id from `reo models`' },
    ],
  },

  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    tagline: 'Free: 1,500 req/day · 1M context · no card. Best for agents.',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyEnv: 'GEMINI_API_KEY',
    keyHint: 'Free key from aistudio.google.com/api-keys (no payment method)',
    // new keys look like "AQ.Ab8RN6…"; older ones start with "AIza"
    keyPrefix: '',
    docs: 'https://aistudio.google.com/api-keys',
    supportsTools: true,
    // Gemini ids change often; `reo models` always asks the live endpoint.
    // "-latest" aliases survive Google's model retirements; pinned ids
    // (e.g. gemini-2.5-flash) now 404 for new projects.
    models: [
      { id: 'gemini-flash-latest', label: 'Gemini Flash (latest, free, recommended)', recommended: true },
      { id: 'gemini-flash-lite-latest', label: 'Gemini Flash-Lite (latest, fastest)' },
      { id: 'gemini-pro-latest', label: 'Gemini Pro (latest, smarter/slower)' },
      { id: 'custom', label: 'Other — type any model id from `reo models`' },
    ],
  },

  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    tagline: 'One key, 300+ models (some free).',
    baseUrl: 'https://openrouter.ai/api/v1',
    keyEnv: 'OPENROUTER_API_KEY',
    keyHint: 'Create a key at openrouter.ai/keys',
    keyPrefix: 'sk-or-',
    docs: 'https://openrouter.ai/keys',
    supportsTools: true,
    headers: {
      'HTTP-Referer': 'https://github.com/siddhantpashte123-hub/reo',
      'X-Title': 'Reo Code',
    },
    models: [
      { id: 'qwen/qwen3-coder:free', label: 'Qwen3 Coder (free)', recommended: true },
      { id: 'deepseek/deepseek-chat-v3:free', label: 'DeepSeek V3 (free)' },
      { id: 'meta-llama/llama-3.3-70b-instruct:free', label: 'Llama 3.3 70B (free)' },
      { id: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4 (paid)' },
      { id: 'openai/gpt-4o-mini', label: 'GPT-4o mini (paid)' },
      { id: 'custom', label: 'Other — type any model id from `reo models`' },
    ],
  },

  openai: {
    id: 'openai',
    label: 'OpenAI',
    tagline: 'Official OpenAI API.',
    baseUrl: 'https://api.openai.com/v1',
    keyEnv: 'OPENAI_API_KEY',
    keyHint: 'Create a key at platform.openai.com/api-keys',
    keyPrefix: 'sk-',
    docs: 'https://platform.openai.com/api-keys',
    supportsTools: true,
    models: [
      { id: 'gpt-4o-mini', label: 'GPT-4o mini', recommended: true },
      { id: 'gpt-4o', label: 'GPT-4o' },
      { id: 'gpt-4.1-mini', label: 'GPT-4.1 mini' },
      { id: 'o4-mini', label: 'o4-mini' },
    ],
  },

  custom: {
    id: 'custom',
    label: 'Other / Self-hosted',
    tagline: 'Any OpenAI-compatible endpoint (Ollama, vLLM, Together, DeepSeek…).',
    baseUrl: '',
    keyEnv: 'CUSTOM_API_KEY',
    keyHint: 'Paste your API key (or "none" for local servers like Ollama)',
    keyPrefix: '',
    docs: '',
    supportsTools: true,
    models: [],
  },
};

const ORDER = ['gemini', 'groq', 'openrouter', 'openai', 'custom'];

function getProvider(id) {
  return PROVIDERS[id] || null;
}

function recommendedModel(id) {
  const p = getProvider(id);
  if (!p || !p.models.length) return null;
  const rec = p.models.find((m) => m.recommended);
  return (rec || p.models[0]).id;
}

module.exports = { PROVIDERS, ORDER, getProvider, recommendedModel };
