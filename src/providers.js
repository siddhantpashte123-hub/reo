'use strict';
/**
 * Reo Code — provider registry
 * Groq, OpenRouter, OpenAI and any OpenAI-compatible endpoint share one
 * chat-completions wire format, so one client serves them all.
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
    models: [
      { id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B Versatile', recommended: true },
      { id: 'llama-3.1-8b-instant', label: 'Llama 3.1 8B Instant (fast)' },
      { id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B' },
      { id: 'openai/gpt-oss-20b', label: 'GPT-OSS 20B' },
      { id: 'qwen/qwen3-32b', label: 'Qwen 3 32B' },
      { id: 'moonshotai/kimi-k2-instruct', label: 'Kimi K2 Instruct' },
      { id: 'deepseek-r1-distill-llama-70b', label: 'DeepSeek R1 Distill 70B' },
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
      { id: 'meta-llama/llama-3.3-70b-instruct:free', label: 'Llama 3.3 70B (free)', recommended: true },
      { id: 'qwen/qwen3-coder:free', label: 'Qwen3 Coder (free)' },
      { id: 'deepseek/deepseek-chat-v3-0324:free', label: 'DeepSeek V3 (free)' },
      { id: 'google/gemini-2.0-flash-exp:free', label: 'Gemini 2.0 Flash (free)' },
      { id: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4 (paid)' },
      { id: 'openai/gpt-4o-mini', label: 'GPT-4o mini (paid)' },
      { id: 'custom', label: 'Other — type a model id' },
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

const ORDER = ['groq', 'openrouter', 'openai', 'custom'];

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
