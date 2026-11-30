'use strict';
/**
 * Reo Code — tool layer
 * The agent can do anything a sudo user on the VPS can do: read/write files,
 * run shell commands, start servers, and expose ports through pinggy.io.
 * Everything destructive is routed through the approval callback.
 */

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { paths } = require('./config');

const MAX_READ_BYTES = 400 * 1024;
const MAX_OUTPUT = 60 * 1024;

/* ------------------------------------------------------------------ */
/* Registry                                                            */
/* ------------------------------------------------------------------ */

const registry = new Map();

function define(def) {
  registry.set(def.name, def);
}

function toOpenAITools() {
  return [...registry.values()]
    .filter((t) => t.enabled !== false)
    .map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters || { type: 'object', properties: {} },
      },
    }));
}

/* ------------------------------------------------------------------ */
/* Process registry (background servers + tunnels)                     */
/* ------------------------------------------------------------------ */

const processes = new Map();
let procSeq = 0;

function startBg({ command, cwd = process.cwd(), name }) {
  const id = `p${++procSeq}`;
  const child = spawn('/bin/bash', ['-lc', command], {
    cwd,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, FORCE_COLOR: '0' },
  });
  const entry = {
    id,
    name: name || command.slice(0, 40),
    command,
    cwd,
    child,
    pid: child.pid,
    startedAt: Date.now(),
    logs: [],
    exitCode: null,
    port: null,
  };
  const push = (chunk) => {
    const s = chunk.toString();
    entry.logs.push(s);
    if (entry.logs.length > 800) entry.logs.shift();
    const m = s.match(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{2,5})/);
    if (m && !entry.port) entry.port = Number(m[1]);
  };
  child.stdout.on('data', push);
  child.stderr.on('data', push);
  child.on('exit', (code) => {
    entry.exitCode = code;
    entry.logs.push(`\n[process exited with code ${code}]\n`);
  });
  // don't let the child keep the parent alive
  child.unref();
  processes.set(id, entry);
  return entry;
}

function stopBg(id) {
  const c = processes.get(id);
  if (!c) return false;
  try {
    process.kill(-c.child.pid, 'SIGTERM');
  } catch {
    try {
      c.child.kill('SIGTERM');
    } catch {
      /* ignore */
    }
  }
  return true;
}

function bgLogs(id, tail = 60) {
  const c = processes.get(id);
  if (!c) return null;
  const all = c.logs.join('').split('\n');
  return all.slice(-tail).join('\n');
}

/* ------------------------------------------------------------------ */
/* Safety                                                              */
/* ------------------------------------------------------------------ */

const DANGEROUS = [
  /\brm\s+-rf\s+\/(?!\/)\S*/i,
  /\bmkfs\b/i,
  /\bdd\s+if=.*of=\/dev\//i,
  /:\(\)\s*\{\s*:\|\s*:\s*&\s*\}\s*;\s*:/, // fork bomb
  /\bshutdown\b|\breboot\b|\bpoweroff\b/i,
  />\s*\/dev\/sd[a-z]/i,
  /\bchmod\s+-R\s+777\s+\/$/i,
  /\biptables\s+-F\b/i,
];

function isDangerous(command) {
  return DANGEROUS.some((re) => re.test(command));
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function resolvePath(p, cwd) {
  if (!p) return cwd || process.cwd();
  let out = p;
  if (out.startsWith('~/')) out = path.join(os.homedir(), out.slice(2));
  if (out === '~') out = os.homedir();
  return path.isAbsolute(out) ? out : path.resolve(cwd || process.cwd(), out);
}

function clip(str) {
  if (str.length <= MAX_OUTPUT) return str;
  return str.slice(0, MAX_OUTPUT) + `\n… [truncated ${str.length - MAX_OUTPUT} chars]`;
}

function runShell(command, { cwd, timeout = 120000, env } = {}) {
  return new Promise((resolve) => {
    const child = spawn('/bin/bash', ['-lc', command], {
      cwd: cwd || process.cwd(),
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }, timeout);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out: clip(out), err: clip(err), killed });
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, out: '', err: e.message, killed: false });
    });
  });
}

/* ------------------------------------------------------------------ */
/* Tool definitions                                                    */
/* ------------------------------------------------------------------ */

define({
  name: 'read_file',
  description: 'Read a UTF-8 text file from the machine. Supports offset/limit line ranges.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path (absolute, ~/, or relative to cwd)' },
      offset: { type: 'integer', description: '1-based first line' },
      limit: { type: 'integer', description: 'Max lines to return (default 2000)' },
    },
    required: ['path'],
  },
  async run({ path: p, offset = 1, limit = 2000 }, ctx) {
    const abs = resolvePath(p, ctx.cwd);
    const st = await fsp.stat(abs).catch(() => null);
    if (!st) return { ok: false, error: `File not found: ${abs}` };
    if (st.isDirectory()) return { ok: false, error: `${abs} is a directory — use list_files` };
    if (st.size > MAX_READ_BYTES) {
      const fh = await fsp.open(abs, 'r');
      const lines = [];
      const buf = Buffer.alloc(65536);
      let rest = '';
      let lineNo = 1;
      let bytes = 0;
      while (bytes < MAX_READ_BYTES) {
        const { bytesRead } = await fh.read(buf, 0, buf.length, bytes);
        if (!bytesRead) break;
        bytes += bytesRead;
        const chunk = rest + buf.slice(0, bytesRead).toString('utf8');
        const parts = chunk.split('\n');
        rest = parts.pop();
        for (const l of parts) {
          if (lineNo >= offset && lines.length < limit) lines.push(l);
          lineNo++;
        }
        if (lines.length >= limit) break;
      }
      await fh.close();
      return { ok: true, content: lines.join('\n'), truncated: true, note: 'large file' };
    }
    const raw = await fsp.readFile(abs, 'utf8');
    const all = raw.split('\n');
    const slice = all.slice(offset - 1, offset - 1 + limit);
    return {
      ok: true,
      content: slice.map((l, i) => `${i + offset}\t${l}`).join('\n'),
      totalLines: all.length,
    };
  },
});

define({
  name: 'write_file',
  description:
    'Create or overwrite a file with full content. Parent directories are created automatically. Use this to add any file to the VPS.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      content: { type: 'string' },
    },
    required: ['path', 'content'],
  },
  async run({ path: p, content }, ctx) {
    const abs = resolvePath(p, ctx.cwd);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, content, 'utf8');
    return { ok: true, path: abs, bytes: Buffer.byteLength(content) };
  },
});

define({
  name: 'edit_file',
  description:
    'Replace an exact string in a file. old_string must match exactly once (or set replace_all). Prefer this over rewriting whole files.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      old_string: { type: 'string' },
      new_string: { type: 'string' },
      replace_all: { type: 'boolean' },
    },
    required: ['path', 'old_string', 'new_string'],
  },
  async run({ path: p, old_string, new_string, replace_all }, ctx) {
    const abs = resolvePath(p, ctx.cwd);
    const raw = await fsp.readFile(abs, 'utf8').catch(() => null);
    if (raw === null) return { ok: false, error: `File not found: ${abs}` };
    if (old_string === new_string) return { ok: false, error: 'old_string and new_string are identical' };
    const count = raw.split(old_string).length - 1;
    if (count === 0) return { ok: false, error: 'old_string not found in file' };
    if (count > 1 && !replace_all) {
      return { ok: false, error: `old_string matches ${count} times — add more context or set replace_all` };
    }
    const next = replace_all ? raw.split(old_string).join(new_string) : raw.replace(old_string, new_string);
    await fsp.writeFile(abs, next, 'utf8');
    return { ok: true, path: abs, replacements: replace_all ? count : 1 };
  },
});

define({
  name: 'list_files',
  description: 'List directory entries with type and size. Skips node_modules/.git noise by default.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      all: { type: 'boolean', description: 'Include hidden files' },
    },
    required: [],
  },
  async run({ path: p, all }, ctx) {
    const abs = resolvePath(p, ctx.cwd);
    const entries = await fsp.readdir(abs, { withFileTypes: true }).catch(() => null);
    if (!entries) return { ok: false, error: `Cannot list ${abs}` };
    const skip = new Set(['node_modules', '.git', '.next', 'dist', 'build', '__pycache__', '.venv']);
    const rows = [];
    for (const e of entries) {
      if (!all && e.name.startsWith('.')) continue;
      if (skip.has(e.name)) {
        rows.push(`${e.name}/  (skipped)`);
        continue;
      }
      let size = '';
      try {
        const s = await fsp.stat(path.join(abs, e.name));
        size = s.isDirectory() ? '' : `  ${s.size}b`;
      } catch {
        /* ignore */
      }
      rows.push(`${e.name}${e.isDirectory() ? '/' : ''}${size}`);
    }
    return { ok: true, path: abs, count: rows.length, entries: rows.join('\n') || '(empty)' };
  },
});

define({
  name: 'search',
  description:
    'Search file contents with ripgrep (falls back to grep) or find files by glob. Use for locating code quickly.',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'Regex/keyword to search' },
      path: { type: 'string', description: 'Directory or file to search (default cwd)' },
      glob: { type: 'string', description: 'Optional file glob, e.g. "*.js" or "**/*.ts"' },
      mode: { type: 'string', enum: ['content', 'files'], description: 'content = grep, files = list filenames matching glob' },
      max: { type: 'integer', description: 'Max results (default 80)' },
    },
    required: ['pattern'],
  },
  async run({ pattern, path: p, glob, mode = 'content', max = 80 }, ctx) {
    const abs = resolvePath(p, ctx.cwd);
    if (mode === 'files') {
      const g = glob || pattern;
      const rg = await runShell(`rg --files -g ${JSON.stringify(g)} ${JSON.stringify(abs)} | head -n ${max}`, {
        cwd: ctx.cwd,
        timeout: 20000,
      });
      if (rg.code === 0) return { ok: true, mode, files: rg.out.trim() || '(none)' };
      const find = await runShell(
        `find ${JSON.stringify(abs)} -path '*/node_modules' -prune -o -name ${JSON.stringify(g.replace(/\*/g, '*'))} -print | head -n ${max}`,
        { cwd: ctx.cwd, timeout: 20000 }
      );
      return { ok: true, mode, files: find.out.trim() || '(none)' };
    }
    const globArg = glob ? `-g ${JSON.stringify(glob)}` : '';
    const rg = await runShell(
      `rg -n --no-heading --color never -S ${globArg} -e ${JSON.stringify(pattern)} ${JSON.stringify(abs)} 2>/dev/null | head -n ${max}`,
      { cwd: ctx.cwd, timeout: 25000 }
    );
    const output = rg.out.trim();
    return { ok: true, mode, matches: output || '(no matches)', count: output ? output.split('\n').length : 0 };
  },
});

define({
  name: 'shell',
  description:
    'Execute a bash command on the VPS and return stdout/stderr/exit code. Full system access (install packages, git, systemctl, curl, etc.). Long-running commands should use start_server instead.',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string' },
      cwd: { type: 'string' },
      timeout: { type: 'integer', description: 'ms, default 120000, max 600000' },
    },
    required: ['command'],
  },
  async run({ command, cwd, timeout }, ctx) {
    const workdir = resolvePath(cwd, ctx.cwd);
    const ms = Math.min(Math.max(1000, timeout || 120000), 600000);
    if (isDangerous(command)) {
      const allowed = await ctx.approve({
        kind: 'dangerous-shell',
        title: 'Destructive shell command',
        detail: command,
      });
      if (!allowed) return { ok: false, error: 'User denied the destructive command.' };
    }
    const res = await runShell(command, { cwd: workdir, timeout: ms });
    return {
      ok: res.code === 0,
      exitCode: res.code,
      stdout: res.out,
      stderr: res.err,
      timedOut: res.killed || undefined,
      cwd: workdir,
    };
  },
});

define({
  name: 'start_server',
  description:
    'Start a long-running process in the background (dev server, API, bot). Returns an id plus any port it printed. Use get_logs to check it and share_port to make it public.',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string' },
      cwd: { type: 'string' },
      name: { type: 'string' },
      port: { type: 'integer', description: 'Port you expect it to listen on' },
    },
    required: ['command'],
  },
  async run({ command, cwd, name, port }, ctx) {
    const workdir = resolvePath(cwd, ctx.cwd);
    const entry = startBg({ command, cwd: workdir, name });
    if (port) entry.port = Number(port);
    await new Promise((r) => setTimeout(r, 1200));
    return {
      ok: true,
      id: entry.id,
      pid: entry.pid,
      port: entry.port,
      status: entry.exitCode === null ? 'running' : `exited(${entry.exitCode})`,
      logs: bgLogs(entry.id, 25),
      hint: entry.port ? `Make it public with share_port({ port: ${entry.port} })` : undefined,
    };
  },
});

define({
  name: 'get_logs',
  description: 'Tail the output of a background process started with start_server.',
  parameters: {
    type: 'object',
    properties: { id: { type: 'string' }, lines: { type: 'integer' } },
    required: ['id'],
  },
  async run({ id, lines = 60 }) {
    const logs = bgLogs(id, lines);
    const entry = processes.get(id);
    if (!entry) return { ok: false, error: `No process ${id}` };
    return {
      ok: true,
      id,
      status: entry.exitCode === null ? 'running' : `exited(${entry.exitCode})`,
      port: entry.port,
      logs,
    };
  },
});

define({
  name: 'list_processes',
  description: 'List background processes started by Reo in this session with their ports and status.',
  parameters: { type: 'object', properties: {} },
  async run() {
    const rows = [...processes.values()].map((p) => ({
      id: p.id,
      name: p.name,
      pid: p.pid,
      port: p.port,
      status: p.exitCode === null ? 'running' : `exited(${p.exitCode})`,
      cmd: p.command.slice(0, 60),
    }));
    return { ok: true, count: rows.length, processes: rows };
  },
});

define({
  name: 'stop_process',
  description: 'Stop a background process by id.',
  parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  async run({ id }) {
    const ok = stopBg(id);
    return ok ? { ok: true, stopped: id } : { ok: false, error: `No process ${id}` };
  },
});

define({
  name: 'http_request',
  description:
    'Make an HTTP request (useful to test your own servers, APIs, webhooks). Returns status, headers and text body.',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string' },
      method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] },
      headers: { type: 'object' },
      body: { type: 'string' },
    },
    required: ['url'],
  },
  async run({ url, method = 'GET', headers = {}, body }) {
    // a hung curl must not freeze the whole agent turn
    const ms = Number(process.env.REO_TIMEOUT_HTTP) > 0 ? Number(process.env.REO_TIMEOUT_HTTP) : 20000;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(new Error(`timed out after ${ms / 1000}s`)), ms);
    if (timer.unref) timer.unref();
    try {
      const res = await fetch(url, { method, headers, body: body && method !== 'GET' ? body : undefined, signal: ctl.signal });
      const text = await res.text();
      return {
        ok: res.ok,
        status: res.status,
        headers: Object.fromEntries(res.headers.entries()),
        body: clip(text.slice(0, 20000)),
      };
    } catch (e) {
      return { ok: false, error: e.name === 'AbortError' ? `request timed out after ${ms / 1000}s` : e.message };
    } finally {
      clearTimeout(timer);
    }
  },
});

define({
  name: 'todo_write',
  description:
    'Maintain a short task list for multi-step work. Call this when starting a task with 3+ steps and update it as you go.',
  parameters: {
    type: 'object',
    properties: {
      todos: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            task: { type: 'string' },
            status: { type: 'string', enum: ['pending', 'in_progress', 'done'] },
          },
          required: ['task', 'status'],
        },
      },
    },
    required: ['todos'],
  },
  async run({ todos }, ctx) {
    ctx.todos = todos;
    return { ok: true, todos };
  },
});

define({
  name: 'ask_user',
  description:
    'Ask the user a clarifying question when a decision truly blocks progress. Provide 2-4 concrete options.',
  parameters: {
    type: 'object',
    properties: {
      question: { type: 'string' },
      options: { type: 'array', items: { type: 'string' } },
    },
    required: ['question'],
  },
  async run({ question, options }, ctx) {
    const answer = await ctx.askUser({ question, options });
    return { ok: true, question, answer };
  },
});

/* ------------------------------------------------------------------ */
/* Tunnels (pinggy.io)                                                 */
/* ------------------------------------------------------------------ */

define({
  name: 'share_port',
  description:
    'Expose a local port to the public internet through pinggy.io and return a shareable https link. Use this whenever the user asks for a link to something running on the VPS.',
  parameters: {
    type: 'object',
    properties: {
      port: { type: 'integer', description: 'Local port to expose' },
      label: { type: 'string', description: 'Friendly description, e.g. "tic tac toe game"' },
    },
    required: ['port'],
  },
  async run({ port, label }, ctx) {
    if (!port) return { ok: false, error: 'port is required' };
    // Reuse an existing tunnel for this port
    for (const p of processes.values()) {
      if (p.tunnelPort === port && p.exitCode === null) {
        return { ok: true, port, url: p.tunnelUrl, reused: true, id: p.id };
      }
    }
    const cmd = `ssh -p 443 -o StrictHostKeyChecking=no -o ServerAliveInterval=30 -o ExitOnForwardFailure=yes -R0:localhost:${port} a.pinggy.io`;
    const entry = startBg({ command: cmd, name: `tunnel:${port}` });
    entry.tunnelPort = port;

    const waitMs = 25000;
    const started = Date.now();
    while (Date.now() - started < waitMs) {
      await new Promise((r) => setTimeout(r, 700));
      const joined = entry.logs.join('');
      const m = joined.match(/https:\/\/[a-zA-Z0-9.-]+\.pinggy\.(?:link|online|io)/);
      if (m) {
        entry.tunnelUrl = m[0];
        ctx.onTunnel?.({ port, url: m[0], id: entry.id, label });
        return { ok: true, id: entry.id, port, url: m[0], note: 'Public tunnel is live. Keep it alive by not stopping the process.' };
      }
      if (entry.exitCode !== null) break;
    }
    const logs = bgLogs(entry.id, 40) || '';
    return {
      ok: false,
      id: entry.id,
      error: 'pinggy did not return a URL in time.',
      logs,
      hint:
        'Ensure `ssh` is installed (apt install -y openssh-client) and outbound port 443 is open. ' +
        'Free pinggy sessions expire after 60 minutes.',
    };
  },
});

define({
  name: 'stop_tunnel',
  description: 'Close a public tunnel previously opened with share_port.',
  parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  async run({ id }) {
    const ok = stopBg(id);
    return ok ? { ok: true, stopped: id } : { ok: false, error: `No tunnel ${id}` };
  },
});

/* ------------------------------------------------------------------ */
/* Dispatch                                                            */
/* ------------------------------------------------------------------ */

async function execute(name, rawArgs, ctx) {
  const tool = registry.get(name);
  if (!tool) return { ok: false, error: `Unknown tool: ${name}` };
  let args = rawArgs;
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args || '{}');
    } catch {
      return { ok: false, error: 'Invalid JSON arguments for tool ' + name };
    }
  }
  try {
    return await tool.run(args || {}, ctx);
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

module.exports = {
  registry,
  define,
  toOpenAITools,
  execute,
  runShell,
  startBg,
  stopBg,
  bgLogs,
  processes,
  resolvePath,
  isDangerous,
  clip,
  paths,
};
