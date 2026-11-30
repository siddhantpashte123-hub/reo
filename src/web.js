'use strict';
/**
 * Reo Code — web dashboard (zero dependencies)
 * Serves a premium dark UI + SSE streaming chat, session history, live
 * servers/tunnels, and in-browser approvals.
 */

const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');
const { execFile } = require('child_process');

const ui = require('./ui');
const { theme } = require('./theme');
const { readConfig, updateConfig, paths, getSecret, setSecret, maskSecret, rememberModel } = require('./config');
const { PROVIDERS, getProvider, recommendedModel } = require('./providers');
const {
  resolveClient,
  listRemoteModels,
  pickWorkingModel,
  findVerifiedModel,
  normalizeModelId,
  ping,
  ReoError,
} = require('./llm');
const { runAgent } = require('./agent');
const { processes, bgLogs, stopBg, execute } = require('./tools');
const { VERSION } = require('./version');

const ASSETS = path.join(__dirname, 'web');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function ensureToken() {
  const cfg = readConfig();
  if (!cfg.web.token) {
    const token = crypto.randomBytes(18).toString('hex');
    updateConfig({ web: { token } });
    return token;
  }
  return cfg.web.token;
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function cookieToken(req) {
  const fromHeader = (req.headers.cookie || '').split(';').map((s) => s.trim()).find((s) => s.startsWith('reo_token='));
  if (fromHeader) return decodeURIComponent(fromHeader.split('=')[1]);
  const fromAuth = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  return fromAuth || null;
}

/* ------------------------------------------------------------------ */
/* Sessions                                                            */
/* ------------------------------------------------------------------ */

const sessionStore = new Map(); // id -> {id,title,messages,createdAt,updatedAt,cwd}

function sessionPath(id) {
  return path.join(paths.sessions, `${id}.json`);
}

function loadSession(id) {
  if (sessionStore.has(id)) return sessionStore.get(id);
  try {
    const s = JSON.parse(fs.readFileSync(sessionPath(id), 'utf8'));
    sessionStore.set(id, s);
    return s;
  } catch {
    return null;
  }
}

function saveSession(s) {
  s.updatedAt = new Date().toISOString();
  try {
    fs.mkdirSync(paths.sessions, { recursive: true });
    fs.writeFileSync(sessionPath(s.id), JSON.stringify(s, null, 2));
  } catch {
    /* ignore */
  }
}

function newSession(title = 'New session') {
  const s = {
    id: new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14) + '-' + crypto.randomBytes(2).toString('hex'),
    title,
    messages: [],
    cwd: process.cwd(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  sessionStore.set(s.id, s);
  saveSession(s);
  return s;
}

function listSessions() {
  const out = [];
  try {
    for (const f of fs.readdirSync(paths.sessions)) {
      if (!f.endsWith('.json')) continue;
      const id = f.replace(/\.json$/, '');
      const s = loadSession(id);
      if (s) out.push({ id: s.id, title: s.title, updatedAt: s.updatedAt, count: s.messages.length });
    }
  } catch {
    /* ignore */
  }
  return out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 100);
}

/* ------------------------------------------------------------------ */
/* Pending approvals (web)                                             */
/* ------------------------------------------------------------------ */

const pendingApprovals = new Map();

function webApprove(req) {
  return new Promise((resolve) => {
    const id = crypto.randomBytes(6).toString('hex');
    pendingApprovals.set(id, { resolve, req });
    const t = setTimeout(() => {
      if (pendingApprovals.has(id)) {
        pendingApprovals.delete(id);
        resolve(false);
      }
    }, 120000);
    t.unref?.();
    // The SSE writer picks this up via the pending list
    webBus.emit('approval', { id, ...req });
  });
}

/* simple event bus so the active SSE stream can forward approvals */
const webBus = (() => {
  const handlers = new Map();
  return {
    on(evt, fn) {
      if (!handlers.has(evt)) handlers.set(evt, new Set());
      handlers.get(evt).add(fn);
      return () => handlers.get(evt).delete(fn);
    },
    emit(evt, data) {
      for (const fn of handlers.get(evt) || []) fn(data);
    },
  };
})();

/* ------------------------------------------------------------------ */
/* Router                                                              */
/* ------------------------------------------------------------------ */

function statePayload() {
  const cfg = readConfig();
  const provider = cfg.provider ? getProvider(cfg.provider) : null;
  const key = provider ? getSecret(provider.keyEnv) : null;
  return {
    version: VERSION,
    configured: !!(cfg.provider && cfg.model),
    provider: cfg.provider,
    model: cfg.model,
    baseUrl: cfg.baseUrl,
    name: cfg.name,
    approveMode: cfg.agent.approveMode,
    maxSteps: cfg.agent.maxSteps,
    apiKeyMasked: maskSecret(key),
    cwd: process.cwd(),
    providers: Object.values(PROVIDERS).map((p) => ({
      id: p.id,
      label: p.label,
      tagline: p.tagline,
      docs: p.docs,
      keyHint: p.keyHint,
      models: p.models,
      baseUrl: p.baseUrl,
    })),
    servers: [...processes.values()].map((p) => ({
      id: p.id,
      name: p.name,
      pid: p.pid,
      port: p.port,
      url: p.tunnelUrl || null,
      status: p.exitCode === null ? 'running' : `exited(${p.exitCode})`,
      command: p.command,
    })),
    sessions: listSessions(),
  };
}

async function apiChat(req, res, body) {
  const sessionId = body.sessionId || newSession().id;
  let session = loadSession(sessionId) || newSession();
  const text = String(body.message || '').trim();
  if (!text) return json(res, 400, { error: 'message required' });

  let client;
  try {
    client = resolveClient();
  } catch (e) {
    return json(res, 400, { error: e.message, hint: e.hint });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const send = (obj) => {
    if (res.writableEnded) return;
    res.write(`data: ${JSON.stringify(obj)}\n\n`);
  };

  const ac = new AbortController();
  req.on('close', () => ac.abort());

  session.messages.push({ role: 'user', content: text });
  if (session.title === 'New session') {
    session.title = text.slice(0, 60);
  }
  saveSession(session);
  send({ type: 'session', id: session.id, title: session.title });

  const unsub = webBus.on('approval', (a) => send({ type: 'approval', id: a.id, title: a.title, detail: a.detail }));

  const hooks = {
    onReasoning: () => send({ type: 'reasoning' }),
    onAssistantDelta: (t) => send({ type: 'delta', text: t }),
    onToolStart: ({ id, name, args }) => send({ type: 'tool_start', id, name, args }),
    onToolEnd: ({ id, name, result }) => send({ type: 'tool_end', id, name, result: compactResult(result) }),
    onTunnel: (t) => send({ type: 'tunnel', ...t }),
    approve: webApprove,
    askUser: async ({ question, options }) => {
      const id = crypto.randomBytes(6).toString('hex');
      send({ type: 'question', id, question, options });
      return new Promise((resolve) => {
        pendingApprovals.set('q:' + id, { resolve, req: { question } });
        setTimeout(() => {
          if (pendingApprovals.has('q:' + id)) {
            pendingApprovals.delete('q:' + id);
            resolve('(no answer)');
          }
        }, 300000).unref?.();
      });
    },
  };

  try {
    const result = await runAgent({ messages: session.messages, cwd: session.cwd || process.cwd(), hooks, client, signal: ac.signal });
    saveSession(session);
    send({ type: 'done', steps: result.steps, toolsUsed: result.toolsUsed, ids: session.messages.length });
  } catch (e) {
    send({ type: 'error', message: e.message, hint: e.hint });
  } finally {
    unsub();
    res.end();
  }
}

function compactResult(r) {
  if (!r) return r;
  const clone = { ...r };
  if (typeof clone.stdout === 'string' && clone.stdout.length > 4000) clone.stdout = clone.stdout.slice(0, 4000) + '…';
  if (typeof clone.content === 'string' && clone.content.length > 6000) clone.content = clone.content.slice(0, 6000) + '…';
  return clone;
}

async function handleApi(req, res, url) {
  const p = url.pathname.replace(/^\/api/, '') || '/';
  const method = req.method.toUpperCase();

  if (p === '/auth' && method === 'POST') {
    const body = await readBody(req);
    const cfg = readConfig();
    if (String(body.token || '') !== String(cfg.web.token || '')) {
      return json(res, 401, { error: 'Invalid token' });
    }
    res.setHeader('Set-Cookie', `reo_token=${encodeURIComponent(cfg.web.token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`);
    return json(res, 200, { ok: true });
  }

  if (p === '/state' && method === 'GET') return json(res, 200, statePayload());

  if (p === '/chat' && method === 'POST') {
    const body = await readBody(req).catch(() => ({}));
    return apiChat(req, res, body);
  }

  if (p === '/models' && method === 'POST') {
    const body = await readBody(req);
    const cfg = readConfig();
    const providerId = body.provider || cfg.provider;
    const provider = getProvider(providerId);
    if (!provider) return json(res, 400, { error: 'unknown provider' });
    const key = body.apiKey || getSecret(provider.keyEnv) || '';
    if (!key && provider.id !== 'custom') return json(res, 200, { models: provider.models, remote: [], needKey: true });
    const client = {
      providerId,
      provider,
      apiKey: key,
      baseUrl: (body.baseUrl || provider.baseUrl || '').replace(/\/$/, ''),
      model: 'probe',
    };
    const remote = await listRemoteModels(client);
    return json(res, 200, { models: provider.models, remote });
  }

  if (p === '/setup' && method === 'POST') {
    const body = await readBody(req);
    const provider = getProvider(body.provider);
    if (!provider) return json(res, 400, { error: 'unknown provider' });
    const baseUrl = (body.baseUrl || provider.baseUrl || '').replace(/\/$/, '');
    let model = normalizeModelId(body.model || recommendedModel(provider.id) || '');
    const apiKey = body.apiKey || getSecret(provider.keyEnv) || '';
    if (!model) return json(res, 400, { error: 'model required' });
    if (provider.id !== 'custom' && !apiKey) return json(res, 400, { error: 'api key required' });

    const client = { providerId: provider.id, provider, apiKey, baseUrl, model };
    let verify = { ok: false };
    let healed = null;
    try {
      verify = await ping(client);
    } catch (e) {
      // model retired? pick one that exists, verify that instead of failing
      if (e.status === 404) {
        const found = await findVerifiedModel(client, { prefer: model, limit: 3 });
        const pick = { model: found.model, available: found.available };
        if (pick.model) {
          const retry = await ping({ ...client, model: pick.model }).catch(() => null);
          if (retry) {
            verify = retry;
            healed = { from: model, to: pick.model, available: pick.available.length };
            model = pick.model;
          } else {
            return json(res, 400, {
              error: e.message,
              hint: e.hint,
              detail: e.detail,
              models: pick.available.slice(0, 40),
            });
          }
        } else {
          return json(res, 400, { error: e.message, hint: e.hint, detail: e.detail });
        }
      } else {
        return json(res, 400, { error: e.message, hint: e.hint, detail: e.detail });
      }
    }
    if (apiKey) setSecret(provider.keyEnv, apiKey);
    updateConfig({ provider: provider.id, model, baseUrl, name: body.name || readConfig().name });
    rememberModel(provider.id, model);
    return json(res, 200, { ok: true, provider: provider.id, model, verify, healed });
  }

  if (p === '/config' && method === 'POST') {
    const body = await readBody(req);
    const patch = {};
    if (body.approveMode) patch.agent = { approveMode: body.approveMode, autoApprove: body.approveMode === 'auto' };
    if (body.maxSteps) patch.agent = { ...(patch.agent || {}), maxSteps: Number(body.maxSteps) };
    if (body.name) patch.name = body.name;
    updateConfig(patch);
    return json(res, 200, statePayload());
  }

  if (p === '/approve' && method === 'POST') {
    const body = await readBody(req);
    const entry = pendingApprovals.get(body.id);
    if (!entry) return json(res, 404, { error: 'expired' });
    pendingApprovals.delete(body.id);
    entry.resolve(!!body.allow);
    return json(res, 200, { ok: true });
  }

  if (p === '/answer' && method === 'POST') {
    const body = await readBody(req);
    const entry = pendingApprovals.get('q:' + body.id);
    if (!entry) return json(res, 404, { error: 'expired' });
    pendingApprovals.delete('q:' + body.id);
    entry.resolve(String(body.answer || ''));
    return json(res, 200, { ok: true });
  }

  if (p === '/sessions' && method === 'GET') return json(res, 200, { sessions: listSessions() });

  if (p === '/sessions' && method === 'POST') {
    const s = newSession();
    return json(res, 200, { session: { id: s.id, title: s.title, messages: [] } });
  }

  if (p.startsWith('/sessions/') && method === 'GET') {
    const id = p.split('/')[2];
    const s = loadSession(id);
    if (!s) return json(res, 404, { error: 'not found' });
    return json(res, 200, { session: s });
  }

  if (p.startsWith('/sessions/') && method === 'DELETE') {
    const id = p.split('/')[2];
    try {
      fs.unlinkSync(sessionPath(id));
    } catch {
      /* ignore */
    }
    sessionStore.delete(id);
    return json(res, 200, { ok: true });
  }

  if (p === '/processes' && method === 'GET') {
    return json(res, 200, { servers: statePayload().servers });
  }

  if (p.startsWith('/processes/') && method === 'DELETE') {
    const id = p.split('/')[2];
    return json(res, 200, { ok: stopBg(id) });
  }

  if (p.startsWith('/processes/') && p.endsWith('/logs') && method === 'GET') {
    const id = p.split('/')[2];
    const logs = bgLogs(id, 200);
    return json(res, logs ? 200 : 404, { id, logs: logs || '' });
  }

  if (p === '/share' && method === 'POST') {
    const body = await readBody(req);
    const r = await execute('share_port', { port: Number(body.port) }, { cwd: process.cwd() });
    return json(res, r.ok ? 200 : 500, r);
  }

  if (p === '/exec' && method === 'POST') {
    const body = await readBody(req);
    const r = await execute('shell', { command: String(body.command || ''), timeout: 60000 }, { cwd: process.cwd() });
    return json(res, 200, r);
  }

  if (p === '/ports' && method === 'GET') {
    return new Promise((resolve) => {
      execFile('/bin/bash', ['-lc', "ss -ltn 2>/dev/null | awk 'NR>1{print $4}'"], { timeout: 5000 }, (err, stdout) => {
        const ports = String(stdout || '')
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .map((l) => Number(l.split(':').pop()))
          .filter((n) => Number.isFinite(n));
        json(res, 200, { ports: [...new Set(ports)].sort((a, b) => a - b) });
        resolve();
      });
    });
  }

  if (p === '/health' && method === 'GET') {
    return json(res, 200, { ok: true, version: VERSION, uptime: process.uptime() });
  }

  return json(res, 404, { error: 'not found' });
}

function serveStatic(req, res, url) {
  let rel = url.pathname === '/' ? '/index.html' : url.pathname;
  rel = decodeURIComponent(rel).replace(/^\/assets\//, '/');
  const full = path.join(ASSETS, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!full.startsWith(ASSETS)) {
    res.writeHead(403);
    return res.end('forbidden');
  }
  fs.readFile(full, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('not found');
    }
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=3600',
    });
    res.end(data);
  });
}

/* ------------------------------------------------------------------ */
/* Server                                                              */
/* ------------------------------------------------------------------ */

function createServer({ host = '0.0.0.0' } = {}) {
  const token = ensureToken();

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

    // ---- auth -----------------------------------------------------
    const urlToken = url.searchParams.get('token');
    const provided = urlToken || cookieToken(req);
    const isApi = url.pathname.startsWith('/api/');
    const isShell = !isApi; // static shell is safe to serve; every API call needs the token
    const isPublic =
      url.pathname === '/health' ||
      url.pathname === '/api/auth' ||
      url.pathname.startsWith('/assets/') ||
      isShell;

    if (urlToken && urlToken === token) {
      res.setHeader('Set-Cookie', `reo_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`);
    }

    // allow proxied/preview hosts and cross-origin requests from the same host
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }

    if (!isPublic && provided !== token) {
      if (isApi) {
        return json(res, 401, {
          error: 'unauthorized',
          hint: 'Paste your dashboard token, or open the link printed by `reo web` (it contains ?token=…).',
        });
      }
      res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(
        `<!doctype html><meta charset="utf-8"><body style="background:#1b1a18;color:#e8e4de;font-family:ui-monospace,monospace;display:grid;place-items:center;height:100vh;margin:0">
        <div style="text-align:center;max-width:520px">
          <div style="font-size:40px;color:#f0a07c">✻ Reo</div>
          <h2 style="font-weight:600">Dashboard locked</h2>
          <p style="color:#8f8a82;line-height:1.6">Open the link printed by <code>reo web</code> — it includes your access token.
          You can also paste the token below.</p>
          <form method="get"><input name="token" placeholder="access token" style="background:#242220;border:1px solid #35322f;color:#e8e4de;padding:10px 14px;border-radius:10px;width:260px">
          <button style="background:#f0a07c;border:0;color:#1b1a18;padding:10px 16px;border-radius:10px;font-weight:600">Enter</button></form>
        </div></body>`
      );
    }

    try {
      if (isApi) return await handleApi(req, res, url);
      return serveStatic(req, res, url);
    } catch (e) {
      if (process.env.REO_DEBUG) console.error(e);
      if (!res.headersSent) return json(res, 500, { error: e.message });
      try {
        res.end();
      } catch {
        /* ignore */
      }
    }
  });
}

async function startWebServer({ port, host = '0.0.0.0', open = true } = {}) {
  const cfg = readConfig();
  port = port || cfg.web.port || 4317;
  const token = ensureToken();

  return new Promise((resolve, reject) => {
    const server = createServer({ host });
    server.on('error', (e) => {
      if (e.code === 'EADDRINUSE') {
        reject(new Error(`Port ${port} is busy. Try: reo web --port ${port + 1}`));
      } else reject(e);
    });
    server.listen(port, host, () => {
      const local = `http://localhost:${port}/?token=${token}`;
      ui.blank();
      console.log(ui.banner({ subtitle: 'web dashboard', compact: true }));
      ui.blank();
      ui.success('Dashboard running on ' + theme.bold(theme.brand(`http://${host}:${port}`)));
      ui.info('Open with token: ' + theme.info(local));
      console.log('  ' + theme.faint('token') + '  ' + theme.text(theme.bold(token)));
      ui.blank();
      console.log('  ' + theme.faint('Protected by the token above — paste it if the browser asks.'));
      console.log(
        '  ' +
          theme.faint('Remote VPS? run `reo tunnel ' + port + '` and open the https link with ') +
          theme.text('/?token=' + token)
      );
      ui.blank();
      ui.blank();
      if (open && !process.env.REO_NO_OPEN) {
        const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
        execFile(opener, [local], () => {});
      }
      resolve({ server, port, token });
    });
  });
}

module.exports = { startWebServer, createServer, ensureToken };
