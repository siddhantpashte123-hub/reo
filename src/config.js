'use strict';
/**
 * Reo Code — configuration store
 * All config lives in ~/.reo/ (never inside the project) so an installed
 * VPS-wide agent keeps its identity, keys and history in one place.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const HOME = process.env.REO_HOME || path.join(os.homedir(), '.reo');

const paths = {
  home: HOME,
  config: path.join(HOME, 'config.json'),
  env: path.join(HOME, '.env'),
  history: path.join(HOME, 'history.jsonl'),
  sessions: path.join(HOME, 'sessions'),
  projects: path.join(HOME, 'projects'),
  logs: path.join(HOME, 'logs'),
  bin: path.join(HOME, 'bin'),
  state: path.join(HOME, 'state'),
  models: path.join(HOME, 'models.json'),
};

/**
 * Per-provider memory: last model that actually worked for this key/account.
 * Survives model id renames and lets Reo self-heal after a 404.
 */
function rememberModel(providerId, model) {
  if (!providerId || !model) return;
  try {
    const statePath = paths.models || path.join(HOME, 'models.json');
    let state = {};
    try {
      state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    } catch {
      state = {};
    }
    state[providerId] = { model, at: new Date().toISOString() };
    fs.mkdirSync(HOME, { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
  } catch {
    /* ignore */
  }
}

function lastGoodModel(providerId) {
  try {
    const statePath = paths.models || path.join(HOME, 'models.json');
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    return state?.[providerId]?.model || null;
  } catch {
    return null;
  }
}

function ensureDirs() {
  for (const p of [paths.home, paths.sessions, paths.projects, paths.logs, paths.bin, paths.state]) {
    fs.mkdirSync(p, { recursive: true });
  }
}

const DEFAULT_CONFIG = {
  version: 1,
  provider: null, // 'groq' | 'openrouter' | 'openai' | 'custom'
  model: null,
  baseUrl: null,
  name: null, // user's display name
  theme: 'reo',
  createdAt: null,
  updatedAt: null,
  web: { port: 4317, host: '0.0.0.0', token: null },
  agent: {
    maxSteps: 40,
    autoApprove: false,
    approveMode: 'ask', // 'ask' | 'auto' | 'dangerous'
    stream: true,
    temperature: 0.3,
    maxTokens: 4096,
  },
  tools: {
    shell: true,
    network: true,
    tunnels: true,
  },
};

function deepMerge(base, extra) {
  if (Array.isArray(base) || Array.isArray(extra)) return extra === undefined ? base : extra;
  if (typeof base !== 'object' || base === null) return extra === undefined ? base : extra;
  if (typeof extra !== 'object' || extra === null) return base;
  const out = { ...base };
  for (const k of Object.keys(extra)) out[k] = deepMerge(base[k], extra[k]);
  return out;
}

function readConfig() {
  ensureDirs();
  try {
    const raw = fs.readFileSync(paths.config, 'utf8');
    return deepMerge(DEFAULT_CONFIG, JSON.parse(raw));
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function writeConfig(cfg) {
  ensureDirs();
  const next = { ...cfg, updatedAt: new Date().toISOString() };
  if (!next.createdAt) next.createdAt = next.updatedAt;
  const tmp = paths.config + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, paths.config);
  return next;
}

function updateConfig(patch) {
  return writeConfig(deepMerge(readConfig(), patch));
}

/** Parse a simple KEY=VALUE .env file (no dependency on dotenv). */
function readEnvFile() {
  const out = {};
  try {
    const raw = fs.readFileSync(paths.env, 'utf8');
    for (const line of raw.split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
      if (!m) continue;
      let val = m[2].trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      out[m[1]] = val;
    }
  } catch {
    /* ignore */
  }
  return out;
}

function writeEnvFile(vars) {
  ensureDirs();
  const merged = { ...readEnvFile(), ...vars };
  const body =
    '# Reo Code secrets — keep this file private (chmod 600)\n' +
    Object.entries(merged)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') +
    '\n';
  fs.writeFileSync(paths.env, body, { mode: 0o600 });
  try {
    fs.chmodSync(paths.env, 0o600);
  } catch {
    /* ignore */
  }
  return merged;
}

function getSecret(name) {
  if (process.env[name]) return process.env[name];
  return readEnvFile()[name] || null;
}

function setSecret(name, value) {
  writeEnvFile({ [name]: value });
}

function maskSecret(value) {
  if (!value) return '';
  const s = String(value);
  if (s.length <= 10) return s.slice(0, 2) + '••••';
  return s.slice(0, 6) + '••••••••' + s.slice(-4);
}

ensureDirs();

module.exports = {
  paths,
  HOME,
  ensureDirs,
  DEFAULT_CONFIG,
  readConfig,
  writeConfig,
  updateConfig,
  readEnvFile,
  writeEnvFile,
  getSecret,
  setSecret,
  maskSecret,
  deepMerge,
  rememberModel,
  lastGoodModel,
};
