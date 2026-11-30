'use strict';
/**
 * Reo Code — terminal REPL
 * A Claude-Code-style session: one boxed prompt, streaming answers,
 * inline tool activity, slash commands, and a live todo strip.
 */

const fs = require('fs');
const path = require('path');
const { theme, visibleLength, truncate, padEnd } = require('./theme');
const ui = require('./ui');
const { runAgent } = require('./agent');
const {
  readConfig,
  updateConfig,
  paths,
  getSecret,
  maskSecret,
  rememberModel,
  lastGoodModel,
} = require('./config');
const {
  resolveClient,
  ReoError,
  listRemoteModels,
  pickWorkingModel,
  findVerifiedModel,
} = require('./llm');
const { processes, bgLogs, stopBg, execute } = require('./tools');
const { VERSION } = require('./version');

const SLASH = [
  { cmd: '/help', desc: 'show all commands' },
  { cmd: '/setup', desc: 'change provider, key or model' },
  { cmd: '/model', desc: 'show or switch model' },
  { cmd: '/models', desc: 'list model ids your API key can actually use' },
  { cmd: '/status', desc: 'config + server health' },
  { cmd: '/clear', desc: 'start a fresh conversation' },
  { cmd: '/todos', desc: 'show current task list' },
  { cmd: '/ps', desc: 'background servers' },
  { cmd: '/logs', desc: 'tail a background server' },
  { cmd: '/link', desc: 'share a port publicly (pinggy)' },
  { cmd: '/port', desc: 'list listening ports' },
  { cmd: '/cost', desc: 'token usage this session' },
  { cmd: '/web', desc: 'start the web dashboard' },
  { cmd: '/setup-reset', desc: 'forget provider + key' },
  { cmd: '/exit', desc: 'quit (Ctrl-C twice)' },
];

function styledPromptLine() {
  return `  ${theme.brand('❯')} `;
}

function fmtArgs(args) {
  const json = JSON.stringify(args || {});
  return truncate(json.length > 90 ? json.slice(0, 90) + '…' : json, 90);
}

function toolLabel(name, args) {
  switch (name) {
    case 'read_file':
      return 'Read ' + theme.text(args.path || '');
    case 'write_file':
      return 'Write ' + theme.text(args.path || '') + theme.faint(` (${(args.content || '').split('\n').length} lines)`);
    case 'edit_file':
      return 'Edit ' + theme.text(args.path || '');
    case 'list_files':
      return 'List ' + theme.text(args.path || '.');
    case 'search':
      return 'Search ' + theme.brandSoft(String(args.pattern || '')) + theme.faint(args.glob ? ` in ${args.glob}` : '');
    case 'shell':
      return 'Bash ' + theme.brandSoft(truncate(String(args.command || ''), 72));
    case 'start_server':
      return 'Start ' + theme.brandSoft(truncate(String(args.command || ''), 60));
    case 'get_logs':
      return 'Logs ' + theme.text(args.id || '');
    case 'share_port':
      return 'Tunnel port ' + theme.brand(String(args.port));
    case 'http_request':
      return 'HTTP ' + theme.text(`${args.method || 'GET'} ${args.url || ''}`);
    case 'todo_write':
      return 'Update plan';
    case 'ask_user':
      return 'Ask user';
    default:
      return name;
  }
}

function summarizeToolEnd(name, result) {
  if (!result) return { ok: false, text: 'no result' };
  if (result.ok === false) {
    return { ok: false, text: theme.error(truncate(String(result.error || 'failed'), 100)) };
  }
  switch (name) {
    case 'write_file':
      return { ok: true, text: theme.faint(`${result.bytes} bytes → ${result.path}`) };
    case 'edit_file':
      return { ok: true, text: theme.faint(`${result.replacements} replacement(s)`) };
    case 'read_file':
      return { ok: true, text: theme.faint(`${(result.content || '').split('\n').length} lines${result.truncated ? ' (truncated)' : ''}`) };
    case 'list_files':
      return { ok: true, text: theme.faint(`${result.count} entries`) };
    case 'search':
      return { ok: true, text: theme.faint(`${result.count ?? 0} matches`) };
    case 'shell':
      return { ok: result.exitCode === 0, text: theme.faint(`exit ${result.exitCode}`) };
    case 'start_server':
      return { ok: true, text: theme.faint(`${result.id} · ${result.status}${result.port ? ' · :' + result.port : ''}`) };
    case 'share_port':
      return { ok: true, text: theme.success(result.url || '') };
    case 'todo_write':
      return { ok: true, text: theme.faint(`${(result.todos || []).length} tasks`) };
    default:
      return { ok: true, text: '' };
  }
}

function printTodos(todos) {
  if (!todos || !todos.length) return;
  ui.blank();
  const icon = { done: ui.sym.check, in_progress: theme.brand('◐'), pending: theme.faint('○') };
  for (const t of todos) {
    const txt = t.status === 'done' ? theme.faint(t.task) : theme.text(t.task);
    console.log(`  ${icon[t.status] || '·'} ${txt}`);
  }
}

/* ------------------------------------------------------------------ */
/* Welcome                                                             */
/* ------------------------------------------------------------------ */

function printWelcome(cfg) {
  const w = Math.min(96, (process.stdout.columns || 80) - 2);
  ui.blank();
  const logo = ui.banner({ subtitle: 'your VPS · own API key · zero subscription' });
  console.log(logo);
  ui.blank();

  const providerLine = cfg.provider
    ? `${theme.muted('model')}     ${theme.text(cfg.model)} ${theme.faint('·')} ${theme.brandSoft(cfg.provider)}`
    : `${theme.warn('not configured')} ${theme.faint('— run /setup')}`;
  const cwd = process.cwd();
  const shortCwd = cwd.replace(require('os').homedir(), '~');
  console.log(`  ${providerLine}`);
  console.log(`  ${theme.muted('cwd')}       ${theme.text(shortCwd)}`);
  console.log(`  ${theme.muted('approve')}   ${theme.text(cfg.agent.approveMode)} ${theme.faint('(/approve to change)')}`);
  ui.blank();
  console.log(
    `  ${theme.faint('Type your task in any language. ')}${theme.brand('/help')}${theme.faint(' for commands · ')}${theme.brand('/exit')}${theme.faint(' to quit')}`
  );
  ui.blank();
  console.log(theme.border('─'.repeat(w)));
  ui.blank();
}

function makeLineReader() {
  const readline = require('readline');
  let queue = [];
  let waiting = null;
  let closed = false;
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on('line', (l) => {
    if (waiting) {
      const w = waiting;
      waiting = null;
      w(l);
    } else queue.push(l);
  });
  rl.on('close', () => {
    closed = true;
    if (waiting) {
      const w = waiting;
      waiting = null;
      w(null);
    }
  });
  return function nextLine() {
    process.stdout.write(`  ${theme.brand('❯')} `);
    if (queue.length) return Promise.resolve(queue.shift());
    if (closed) return Promise.resolve(null);
    return new Promise((r) => (waiting = r));
  };
}

/* ------------------------------------------------------------------ */
/* Approval UI                                                         */
/* ------------------------------------------------------------------ */

async function approvePrompt(req) {
  ui.blank();
  const body = [
    theme.warn(theme.bold('Approval needed')) + theme.faint('  ·  ' + (req.title || req.kind)),
    '',
    theme.text(truncate(String(req.detail || ''), 240)),
  ];
  console.log(ui.box(body, { title: '⚠ confirm', color: theme.warn }));
  const ans = await ui.select('Run this?', [
    { label: 'Yes, run it', value: 'yes' },
    { label: 'No, skip', value: 'no' },
    { label: 'Yes, and auto-approve for this session', value: 'always' },
  ]);
  if (ans.value === 'always') {
    updateConfig({ agent: { approveMode: 'auto' } });
    ui.info('Auto-approve enabled for this session.');
    return true;
  }
  return ans.value === 'yes';
}

/* ------------------------------------------------------------------ */
/* Slash commands                                                      */
/* ------------------------------------------------------------------ */

async function handleSlash(input, session) {
  const [rawCmd, ...rest] = input.slice(1).trim().split(/\s+/);
  const arg = rest.join(' ');
  const cmd = rawCmd.toLowerCase();

  switch (cmd) {
    case 'help':
    case '?': {
      ui.blank();
      console.log(ui.rule('commands'));
      const rows = SLASH.map((s) => [theme.brand(s.cmd), theme.muted(s.desc)]);
      console.log(ui.table(['command', 'what it does'], rows));
      ui.blank();
      console.log(`  ${theme.muted('plain text is sent straight to the agent.')}`);
      ui.blank();
      return true;
    }
    case 'exit':
    case 'quit':
    case 'q':
      return 'exit';

    case 'clear':
    case 'new': {
      session.messages.length = 0;
      session.usage = { prompt: 0, completion: 0 };
      session.todos = [];
      console.clear?.();
      printWelcome(readConfig());
      return true;
    }

    case 'setup': {
      const { runSetup } = require('./setup');
      await runSetup({ reset: arg === 'reset' || arg === '--reset' });
      session.client = null;
      printWelcome(readConfig());
      return true;
    }

    case 'setup-reset': {
      const { setSecret } = require('./config');
      const { getProvider } = require('./providers');
      const cfg = readConfig();
      const p = getProvider(cfg.provider);
      if (p) setSecret(p.keyEnv, '');
      updateConfig({ provider: null, model: null, baseUrl: null });
      session.client = null;
      ui.success('Provider and key cleared. Run /setup.');
      return true;
    }

    case 'model': {
      const cfg = readConfig();
      if (!arg) {
        ui.blank();
        console.log(`  ${theme.muted('provider')} ${theme.brandSoft(cfg.provider || '—')}`);
        console.log(`  ${theme.muted('model')}    ${theme.text(cfg.model || '—')}`);
        if (cfg.baseUrl) console.log(`  ${theme.muted('base')}     ${theme.faint(cfg.baseUrl)}`);
        ui.info('Change with: /model <model-id>');
        ui.blank();
        return true;
      }
      const clean = String(arg).replace(/^models\//, '').trim();
      updateConfig({ model: clean });
      session.client = null;
      ui.success('Model set to ' + theme.text(clean));
      return true;
    }

    case 'models':
    case 'ls-models': {
      const cfg = readConfig();
      let client;
      try {
        client = resolveClient();
      } catch (e) {
        ui.error(e.message, e.hint);
        return true;
      }
      const sp = ui.createSpinner(`asking ${client.provider.label} which models exist`).start();
      let ids = [];
      try {
        ids = await listRemoteModels(client);
        sp.stop();
      } catch (e) {
        sp.stop();
        ui.error(e.message, e.hint);
        return true;
      }
      if (!ids.length) {
        ui.warn('Provider did not return a model list. It may not support /models.');
        ui.info('Type any id you know with: /model <id>');
        return true;
      }
      const curated = (client.provider.models || []).map((m) => m.id);
      const rows = ids
        .sort((a, b) => a.localeCompare(b))
        .map((id) => [id === cfg.model ? theme.brand('●') : (curated.includes(id) ? theme.success('●') : ' '), theme.text(id)]);
      ui.blank();
      console.log(ui.rule(`${ids.length} models · ${client.provider.label}`));
      console.log(ui.table(['', 'model id'], rows.slice(0, 60)));
      if (ids.length > 60) ui.info(`… and ${ids.length - 60} more (filter: /models <text>)`);
      ui.blank();
      ui.info('Switch with: /model <id>');
      ui.blank();
      return true;
    }

    case 'heal':
    case 'fix-model': {
      let client;
      try {
        client = resolveClient();
      } catch (e) {
        ui.error(e.message, e.hint);
        return true;
      }
      const sp = ui.createSpinner('testing models that exist on your key').start();
      const found = await findVerifiedModel(client, { prefer: lastGoodModel(client.providerId), limit: 3 });
      sp.stop();
      if (!found.model) {
        ui.error('Could not find any working model on this key.');
        for (const t of found.tried || []) console.log('    ' + theme.faint(t.id + ' → ' + t.error));
        if (found.available?.length) ui.info('Available ids: ' + found.available.slice(0, 10).join(', '));
        ui.info('Run /models to see raw ids, or /setup to change provider.');
        return true;
      }
      const pick = found;
      updateConfig({ model: pick.model });
      rememberModel(client.providerId, pick.model);
      session.client = null;
      ui.success(`Model set to ${theme.text(pick.model)} ${theme.faint('(' + pick.source + ', saved)')}`);
      return true;
    }

    case 'approve': {
      const cfg = readConfig();
      const sel = await ui.select('Approval mode', [
        { label: 'ask' + (cfg.agent.approveMode === 'ask' ? '  ← current' : ''), value: 'ask', description: 'confirm dangerous commands' },
        { label: 'auto' + (cfg.agent.approveMode === 'auto' ? '  ← current' : ''), value: 'auto', description: 'never ask (trusting)' },
      ], { defaultValue: cfg.agent.approveMode === 'auto' ? 1 : 0 });
      updateConfig({ agent: { approveMode: sel.value, autoApprove: sel.value === 'auto' } });
      ui.success('Approval mode: ' + sel.value);
      return true;
    }

    case 'status': {
      const cfg = readConfig();
      const p = cfg.provider ? require('./providers').getProvider(cfg.provider) : null;
      const key = p ? getSecret(p.keyEnv) : null;
      ui.blank();
      console.log(ui.rule('status'));
      const rows = [
        ['reo version', VERSION],
        ['provider', cfg.provider || theme.warn('not set')],
        ['model', cfg.model || '—'],
        ['api key', key ? maskSecret(key) : theme.warn('missing')],
        ['base url', cfg.baseUrl || '—'],
        ['approve mode', cfg.agent.approveMode],
        ['max steps', String(cfg.agent.maxSteps)],
        ['config file', paths.config],
        ['messages', String(session.messages.length)],
        ['tokens', `↑${session.usage.prompt} ↓${session.usage.completion}`],
        ['background procs', String(processes.size)],
      ];
      console.log(ui.table(['key', 'value'], rows));
      ui.blank();
      return true;
    }

    case 'todos': {
      if (!session.todos.length) ui.info('No tasks yet.');
      else printTodos(session.todos);
      return true;
    }

    case 'ps': {
      const { startBg } = require('./tools');
      if (!processes.size) {
        ui.info('No background servers.');
        return true;
      }
      ui.blank();
      const rows = [...processes.values()].map((p) => [
        p.id,
        p.name.split('\n')[0].slice(0, 40),
        p.port ? ':' + p.port : '—',
        p.tunnelUrl || '—',
        p.exitCode === null ? theme.success('running') : theme.faint('exited ' + p.exitCode),
      ]);
      console.log(ui.table(['id', 'name', 'port', 'public url', 'status'], rows));
      ui.blank();
      return true;
    }

    case 'logs': {
      if (!arg) {
        ui.info('Usage: /logs <id>   (see /ps for ids)');
        return true;
      }
      const logs = bgLogs(arg, 40);
      if (!logs) ui.error('No process ' + arg);
      else {
        ui.blank();
        console.log(theme.faint(logs));
        ui.blank();
      }
      return true;
    }

    case 'kill':
    case 'stop': {
      if (!arg) {
        ui.info('Usage: /kill <id>');
        return true;
      }
      const ok = stopBg(arg);
      ok ? ui.success('Stopped ' + arg) : ui.error('No process ' + arg);
      return true;
    }

    case 'port':
    case 'ports': {
      const { runShell } = require('./tools');
      const out = await runShell("ss -ltnp 2>/dev/null || netstat -ltnp 2>/dev/null", { timeout: 6000 });
      ui.blank();
      console.log(theme.faint(out.out.trim() || 'no listening ports'));
      ui.blank();
      return true;
    }

    case 'link': {
      const port = arg || (() => {
        const last = [...processes.values()].reverse().find((p) => p.port && p.exitCode === null);
        return last ? String(last.port) : '';
      })();
      if (!port) {
        ui.info('Usage: /link <port>');
        return true;
      }
      const sp = ui.createSpinner(`opening pinggy tunnel on :${port}`).start();
      const res = await execute('share_port', { port: Number(port) }, { cwd: process.cwd() });
      sp.stop();
      if (res.ok) {
        ui.blank();
        console.log(ui.box([
          theme.success(theme.bold(res.url)),
          '',
          theme.faint('free pinggy tunnel · expires in ~60 min · /ps to track it'),
        ], { title: 'public link', color: theme.success }));
        ui.blank();
      } else {
        ui.error(res.error || 'tunnel failed');
        if (res.logs) console.log(theme.faint(res.logs.split('\n').slice(-8).join('\n')));
        if (res.hint) ui.info(res.hint);
      }
      return true;
    }

    case 'cost': {
      ui.blank();
      ui.info(`This session: ↑${session.usage.prompt} prompt tokens · ↓${session.usage.completion} completion tokens`);
      ui.info('Groq free tier and OpenRouter :free models cost nothing.');
      ui.blank();
      return true;
    }

    case 'web': {
      const { startWebServer } = require('./web');
      const cfg = readConfig();
      ui.info(`Starting dashboard at ${theme.brand(`http://${cfg.web.host}:${cfg.web.port}`)} …`);
      await startWebServer({ port: cfg.web.port, host: cfg.web.host, open: false });
      return true;
    }

    case 'init': {
      const f = path.join(process.cwd(), 'AGENTS.md');
      if (fs.existsSync(f)) {
        ui.info('AGENTS.md already exists — asking agent to refresh it.');
      }
      return {
        run: 'Analyze this repository and write or update AGENTS.md with build/test/run commands, architecture, and conventions. Be concise.',
      };
    }

    default:
      ui.error('Unknown command: /' + cmd, '/help lists everything');
      return true;
  }
}

/* ------------------------------------------------------------------ */
/* Main REPL                                                           */
/* ------------------------------------------------------------------ */

async function startRepl() {
  const cfg = readConfig();
  printWelcome(cfg);

  const session = {
    messages: [],
    usage: { prompt: 0, completion: 0 },
    todos: [],
    client: null,
    exiting: false,
    ctrlC: 0,
  };

  // Ctrl-C while idle: twice to quit
  process.on('SIGINT', () => {
    session.ctrlC++;
    if (session.ctrlC >= 2 || session.busy) {
      ui.blank();
      console.log(theme.faint('  bye — session saved in ' + paths.sessions));
      process.exit(0);
    }
    ui.info('Press Ctrl-C again to quit.');
    setTimeout(() => (session.ctrlC = 0), 2500);
  });

  // piped / non-interactive stdin (tests, CI, `reo < script.txt`)
  const askLine = ui.isTTY() ? () => ui.ask('') : makeLineReader();

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const input = await askLine();
    if (input === null) break;
    if (input === undefined) break;
    const text = String(input).trim();
    if (!text) continue;

    if (text.startsWith('/')) {
      const res = await handleSlash(text, session);
      if (res === 'exit') break;
      if (res && typeof res === 'object' && res.run) {
        await runTurn(session, res.run);
      }
      continue;
    }

    await runTurn(session, text);
  }

  ui.blank();
  console.log(theme.faint('  session ended. reo will be here.'));
  ui.blank();
}

async function runTurn(session, userText) {
  const cfg = readConfig();
  if (!cfg.provider || !cfg.model) {
    ui.warn('No provider configured yet.');
    const { runSetup } = require('./setup');
    await runSetup({});
    return;
  }
  // config says provider X but X has no key saved (the classic half-set-up
  // state that surfaces as a raw HTTP 401 from the provider)
  const { isConfigured } = require('./setup');
  if (!isConfigured()) {
    ui.blank();
    ui.error(`Config points at ${cfg.provider}, but no API key is saved for it.`, 'Providers answer that with HTTP 401.');
    console.log('    ' + theme.muted('Fix in one step: ') + theme.brand('reo connect') + theme.muted('   (paste any key)'));
    ui.blank();
    return;
  }

  session.messages.push({ role: 'user', content: userText });
  session.busy = true;

  let client;
  try {
    client = session.client || resolveClient();
    session.client = client;
  } catch (e) {
    session.busy = false;
    ui.error(e.message, e.hint);
    return;
  }

  const started = Date.now();
  let wroteText = false;
  let reasoningShown = false;

  const out = () => process.stdout;

  const hooks = {
    onNotice: (n) => {
      if (n.kind === 'rate-limit') {
        const code = n.error?.code || 'rate_limit';
        const why = code === 'timeout' ? 'No answer yet' : code === 'rate_limit' ? 'Rate limited' : 'Provider busy';
        // always whole seconds — "waiting 2.240675365758407s" reads like a bug
        const secs = Math.max(1, Math.ceil(n.waitSec || 0));
        out().write(
          `  ${theme.warn('▲')} ${theme.warn(`${why} — retrying in ${secs}s`)} ` +
            theme.faint(`(attempt ${n.attempt}/3 · ${code})`) +
            '\n'
        );
        return;
      }
      if (n.kind === 'fallback') {
        out().write(
          `  ${theme.warn('↻')} ${theme.warn(n.message)}\n` +
            `  ${theme.faint('a saved key on another provider took over — the task keeps going')}\n`
        );
        return;
      }
      if (n.kind === 'fallback-retry') {
        out().write(`  ${theme.warn('↻')} ${theme.warn(n.message)}\n`);
        return;
      }
      if (n.kind === 'fallback-none') {
        out().write(`  ${theme.faint('no other saved key — add one: ')}${theme.brand('reo connect')}\n`);
        return;
      }
      if (n.kind === 'heal-failed') {
        out().write(`  ${ui.sym.err} ${theme.error(n.message)}\n`);
        for (const t of (n.tried || []).slice(0, 3)) out().write(`     ${theme.faint(t.id)} ${theme.muted('→ ' + t.error)}\n`);
        if (n.available?.length) out().write(`     ${theme.faint('available: ' + n.available.slice(0, 8).join(', '))}\n`);
        out().write(`     ${theme.muted('pick one: ')}${theme.brand('/model <id>')}\n`);
        return;
      }
      if (n.kind === 'heal') out().write(`  ${ui.sym.warn} ${theme.warn(n.message)}\n`);
      else if (n.kind === 'healed') {
        out().write(`  ${ui.sym.ok} ${theme.success(n.message)}${n.available?.length ? theme.faint(`  (${n.available.length} models on your key)`) : ''}\n`);
        out().write(`  ${theme.faint('tip: `reo models` lists them all')}\n`);
      }
    },
    onReasoning: (t) => {
      if (!reasoningShown) {
        out().write(theme.faint('  ✻ thinking…\n'));
        reasoningShown = true;
      }
    },
    onAssistantDelta: (t) => {
      if (!wroteText) {
        out().write('\n');
        wroteText = true;
      }
      out().write(theme.text(t));
    },
    onToolStart: ({ name, args }) => {
      if (wroteText) {
        // close any partial line and add breathing room
        out().write('\n');
        wroteText = false;
      }
      const label = toolLabel(name, args);
      out().write(`  ${ui.sym.tool} ${label}\n`);
    },
    onToolEnd: ({ name, result }) => {
      const s = summarizeToolEnd(name, result);
      if (s.text) out().write(`     ${theme.faint('└')} ${s.ok ? '' : ''}${s.text}\n`);
      if (name === 'todo_write' && result?.todos) session.todos = result.todos;
      if (name === 'share_port' && result?.ok && result.url) {
        out().write(`\n  ${theme.success(theme.bold('public link → '))}${theme.underline(theme.info(result.url))}\n`);
      }
    },
    onFinal: (text, meta) => {
      if (wroteText) out().write('\n');
      wroteText = false;
      if (meta.budgetExhausted) {
        ui.warn(`Reached the ${cfg.agent.maxSteps}-step budget. Say "continue" or raise it in /status.`);
      }
    },
    approve: approvePrompt,
    askUser: async ({ question, options }) => {
      ui.blank();
      console.log(`  ${theme.brand('◆')} ${theme.bold(theme.text(question))}`);
      let answer;
      if (options && options.length) {
        const sel = await ui.select('Your answer', options.map((o) => ({ label: o, value: o })));
        answer = sel.value;
      } else {
        answer = await ui.ask('Your answer');
      }
      return answer;
    },
    onTunnel: (t) => {
      out().write(`\n  ${theme.success('⚡ tunnel live')} ${theme.info(t.url)}\n`);
    },
  };

  try {
    const result = await runAgent({ messages: session.messages, cwd: process.cwd(), hooks, client });
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    ui.blank();
    console.log(
      `  ${theme.faint(`✻ done in ${secs}s · ${result.steps} step${result.steps === 1 ? '' : 's'} · ${result.toolsUsed} tool call${result.toolsUsed === 1 ? '' : 's'}`)}`
    );
    ui.blank();
    console.log(theme.border('─'.repeat(Math.min(96, (process.stdout.columns || 80) - 2))));
    ui.blank();
  } catch (e) {
    if (e.name === 'AbortError' || e.message === 'aborted') {
      ui.warn('Interrupted.');
    } else if (e instanceof ReoError) {
      ui.blank();
      ui.error(e.message);
      if (e.detail) console.log('    ' + theme.faint('provider said: ' + truncate(e.detail, 160)));
      if (e.hint) {
        for (const h of String(e.hint).split('\n')) console.log('    ' + theme.muted(h));
      }
      if (e.code === 'rate_limit') {
        console.log(
          '    ' +
            theme.muted('Quick fix: ') +
            theme.brand('/model openai/gpt-oss-20b ') +
            theme.muted('(smaller) or ') +
            theme.brand('/setup') +
            theme.muted(' → Google Gemini (free, 1,500 req/day)')
        );
      }
      ui.blank();
    } else {
      ui.blank();
      ui.error(e.message);
      if (process.env.REO_DEBUG) console.error(e);
      ui.blank();
    }
  } finally {
    session.busy = false;
  }
}

module.exports = { startRepl, runTurn, toolLabel, summarizeToolEnd };
