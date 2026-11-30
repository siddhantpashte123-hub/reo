#!/usr/bin/env node
'use strict';

const { theme } = require('../src/theme');
const ui = require('../src/ui');
const { VERSION } = require('../src/version');

const args = process.argv.slice(2);
const argv = parseArgs(args);

function parseArgs(list) {
  const out = { _: [] };
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      if (v !== undefined) out[k] = v;
      else if (list[i + 1] && !list[i + 1].startsWith('-')) out[k] = list[++i];
      else out[k] = true;
    } else if (a.startsWith('-') && a.length > 1) {
      out[a.slice(1)] = true;
    } else {
      out._.push(a);
    }
  }
  return out;
}

/**
 * `reo connect [key]` — the one-step path: paste a key, everything else is
 * detected, verified and saved. No provider list, no model list, no questions.
 */
async function runConnect({ key, provider, model, base } = {}) {
  const { connect, detectProvider } = require('../src/connect');
  const { maskSecret, paths } = require('../src/config');

  ui.blank();
  console.log(ui.banner({ subtitle: 'connect · paste a key, the rest is automatic' }));
  ui.blank();
  console.log(ui.rule('api key'));

  let apiKey = String(key || '').trim();
  if (!apiKey) {
    if (!ui.isTTY()) {
      ui.error('No API key given.', 'Usage: reo connect <KEY>   (or run it in a terminal)');
      process.exit(1);
    }
    ui.info('Works with Google Gemini (free, no card), Groq, OpenRouter or OpenAI.');
    ui.info('Key shapes: groq gsk_…  ·  openrouter sk-or-…  ·  gemini AQ.…/AIza…  ·  openai sk-…');
    apiKey = await ui.ask('Paste your API key', { mask: true });
    if (!apiKey) {
      ui.error('No key entered.', 'Get a free one at https://aistudio.google.com/api-keys');
      process.exit(1);
    }
  }

  const guessed = provider || detectProvider(apiKey);
  const sp = ui.createSpinner('figuring out which provider this key belongs to…').start();
  let result;
  try {
    result = await connect({ apiKey, providerId: provider, model, baseUrl: base, onProgress: (m) => sp.update(m) });
    sp.stop();
  } catch (e) {
    sp.stop();
    ui.error(e.message);
    for (const t of e.tried || []) ui.info(`${t.label} → ${t.reason}`);
    if (e.hint) for (const h of String(e.hint).split('\n')) ui.info(h);
    process.exit(1);
  }

  ui.blank();
  console.log(
    ui.box(
      [
        theme.bold(theme.brandSoft('Connected')) + theme.faint('  ·  zero questions, ready to build'),
        '',
        `${theme.muted('provider')}   ${theme.text(result.provider.label)}${guessed ? theme.faint('  (detected from key)') : ''}`,
        `${theme.muted('model')}      ${theme.text(result.model)} ${
          result.verified ? theme.success('✓ verified') : theme.warn('(provider busy — will verify on first chat)')
        }`,
        `${theme.muted('key')}        ${theme.faint(maskSecret(apiKey))}`,
        `${theme.muted('models')}     ${theme.faint(String(result.models) + ' on your key · answered in ' + result.ms + 'ms')}`,
        '',
        theme.muted('Saved to ') + theme.faint(paths.config),
      ],
      { title: 'reo' }
    )
  );
  ui.blank();
  console.log('  ' + theme.muted('Start now: ') + theme.bold(theme.brand('reo')) + theme.muted('   ·   dashboard: ') + theme.brand('reo web'));
  ui.blank();
}

function help() {
  ui.blank();
  console.log(ui.banner({ subtitle: 'self-hosted AI coding agent' }));
  ui.blank();
  console.log(ui.rule('usage'));
  console.log(`
  ${theme.brand('reo')}                     ${theme.muted('start the interactive agent')}
  ${theme.brand('reo')} ${theme.faint('"<task>"')}           ${theme.muted('one-shot: do the task, print result, exit')}
  ${theme.brand('reo connect')} ${theme.faint('[key]')}      ${theme.muted('paste a key — provider + model set themselves')}
  ${theme.brand('reo setup')}               ${theme.muted('pick provider · paste key · choose model')}
  ${theme.brand('reo web')}                 ${theme.muted('premium browser dashboard (default :4317)')}
  ${theme.brand('reo tunnel')} ${theme.faint('<port>')}      ${theme.muted('public https link via pinggy.io')}
  ${theme.brand('reo doctor')}              ${theme.muted('check machine, config and provider')}
  ${theme.brand('reo status')}              ${theme.muted('show current config')}
  ${theme.brand('reo model')} ${theme.faint('[id]')}         ${theme.muted('show or switch model')}
  ${theme.brand('reo models')}              ${theme.muted('list model ids your API key can use')}
  ${theme.brand('reo heal')}                ${theme.muted('auto-pick a model that still works')}
  ${theme.brand('reo update')}              ${theme.muted('self-update from npm / git')}
  ${theme.brand('reo version')}             ${theme.muted('print version')}
`);
  console.log(ui.rule('options'));
  console.log(`
  ${theme.brand('--cwd')} ${theme.faint('<dir>')}           ${theme.muted('run in another directory')}
  ${theme.brand('--port')} ${theme.faint('<n>')}            ${theme.muted('web dashboard port')}
  ${theme.brand('--yes')}                   ${theme.muted('auto-approve dangerous commands (use with care)')}
  ${theme.brand('--provider')} ${theme.faint('<id>')}       ${theme.muted('groq | openrouter | openai | custom')}
  ${theme.brand('--model')} ${theme.faint('<id>')}          ${theme.muted('override model')}
  ${theme.brand('--reset')}                 ${theme.muted('with setup: forget previous provider')}
`);
  ui.blank();
  console.log('  ' + theme.faint('Docs & issues: ') + theme.info('https://github.com/siddhantpashte123-hub/reo'));
  ui.blank();
}

async function main() {
  const cmd = argv._[0];
  if (argv.cwd) {
    try {
      process.chdir(argv.cwd);
    } catch (e) {
      ui.error('Cannot cd into ' + argv.cwd + ': ' + e.message);
      process.exit(1);
    }
  }

  const { isConfigured, runSetup } = require('../src/setup');

  if (argv.version || argv.v || cmd === 'version') {
    console.log('Reo Code v' + VERSION + ' (node ' + process.version + ')');
    return;
  }
  if (argv.help || argv.h || cmd === 'help') return help();

  switch (cmd) {
    case 'connect':
    case 'login': {
      await runConnect({ key: argv.key || (argv._ && argv._[1]) || '', provider: argv.provider, model: argv.model, base: argv.base });
      return;
    }

    case 'setup':
    case 'init': {
      await runSetup({
        reset: !!argv.reset,
        provider: argv.provider,
        apiKey: argv.key,
        model: argv.model,
        baseUrl: argv.base,
        skipPrompt: !ui.isTTY(),
      });
      return;
    }

    case 'web':
    case 'dashboard':
    case 'serve': {
      if (!isConfigured()) {
        ui.warn('No provider configured yet — setup first.');
        await runSetup({});
      }
      const { startWebServer } = require('../src/web');
      const { readConfig } = require('../src/config');
      const cfg = readConfig();
      await startWebServer({ port: Number(argv.port) || cfg.web.port, host: argv.host || '0.0.0.0', open: !argv['no-open'] });
      // keep process alive; graceful shutdown
      const shutdown = () => {
        ui.blank();
        ui.info('Dashboard stopped.');
        process.exit(0);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
      return;
    }

    case 'tunnel': {
      const port = Number(argv._[1] || argv.port);
      if (!port) {
        ui.error('Usage: reo tunnel <port>');
        process.exit(1);
      }
      const { execute } = require('../src/tools');
      const sp = ui.createSpinner(`opening pinggy tunnel on :${port}`).start();
      const res = await execute('share_port', { port }, { cwd: process.cwd() });
      sp.stop();
      if (res.ok) {
        ui.blank();
        console.log(ui.box([theme.success(theme.bold(res.url)), '', theme.faint('Ctrl-C to close · free tunnels last ~60 min')], {
          title: 'public link',
          color: theme.success,
        }));
        ui.blank();
        console.log(theme.faint('  keep this running…'));
        process.on('SIGINT', () => {
          execute('stop_tunnel', { id: res.id }, {}).finally(() => process.exit(0));
        });
        setInterval(() => {}, 1 << 30);
      } else {
        ui.error(res.error || 'tunnel failed');
        if (res.hint) ui.info(res.hint);
        process.exit(1);
      }
      return;
    }

    case 'doctor': {
      const { checkEnvironment } = require('../src/setup');
      const { readConfig, getSecret, paths } = require('../src/config');
      const { getProvider } = require('../src/providers');
      const { resolveClient, ping } = require("../src/llm");
      const { maskSecret } = require('../src/config');
      ui.blank();
      console.log(ui.rule('machine'));
      await checkEnvironment();
      ui.blank();
      console.log(ui.rule('config'));
      const cfg = readConfig();
      console.log(ui.table(
        ['key', 'value'],
        [
          ['provider', cfg.provider || '—'],
          ['model', cfg.model || '—'],
          ['base url', cfg.baseUrl || '—'],
          ['approve', cfg.agent.approveMode],
          ['home', paths.home],
        ]
      ));
      ui.blank();
      if (cfg.provider) {
        const p = getProvider(cfg.provider);
        const key = p && getSecret(p.keyEnv);
        console.log(ui.rule('provider check'));
        if (!key && cfg.provider !== 'custom') {
          ui.error('No API key saved for ' + cfg.provider, 'run: reo setup --reset');
        } else {
          const { listRemoteModels } = require('../src/llm');
          const client = resolveClient();
          const sp = ui.createSpinner('pinging provider').start();
          try {
            const r = await ping(client);
            sp.stop();
            ui.success(`Provider OK · ${r.ms}ms · "${r.sample}"`);
          } catch (e) {
            sp.stop();
            ui.error(e.message);
            if (e.detail) console.log('    ' + theme.faint('provider said: ' + String(e.detail).slice(0, 200)));
            if (e.hint) for (const h of String(e.hint).split('\n')) console.log('    ' + theme.muted(h));

            // model gone? say so plainly
            if (e.status === 404) {
              const ids = await listRemoteModels(client);
              if (ids.length) {
                ui.info(`Models your key can use (${ids.length}): ` + ids.slice(0, 10).join(', '));
                ui.info('Fix with: reo heal   (or)   reo model <id>');
              }
            }
          }
        }
        ui.blank();
        console.log('  ' + theme.faint('key: ') + theme.text(maskSecret(key)));
      }
      ui.blank();
      return;
    }

    case 'status': {
      const { readConfig, getSecret, paths, maskSecret } = require('../src/config');
      const { getProvider } = require('../src/providers');
      const cfg = readConfig();
      const p = cfg.provider ? getProvider(cfg.provider) : null;
      const key = p ? getSecret(p.keyEnv) : null;
      ui.blank();
      console.log(ui.banner({ compact: true }));
      ui.blank();
      console.log(ui.table(
        ['key', 'value'],
        [
          ['configured', isConfigured() ? theme.success('yes') : theme.warn('no')],
          ['provider', cfg.provider || '—'],
          ['model', cfg.model || '—'],
          ['api key', key ? maskSecret(key) : '—'],
          ['base url', cfg.baseUrl || '—'],
          ['approve mode', cfg.agent.approveMode],
          ['web port', String(cfg.web.port)],
          ['home', paths.home],
        ]
      ));
      ui.blank();
      return;
    }

    case 'model': {
      const { readConfig, updateConfig } = require('../src/config');
      const next = argv._[1];
      if (!next) {
        const cfg = readConfig();
        console.log(theme.muted('model: ') + theme.text(cfg.model || '—'));
        console.log(theme.muted('provider: ') + theme.text(cfg.provider || '—'));
        return;
      }
      updateConfig({ model: next });
      ui.success('Model set to ' + theme.text(next));
      return;
    }

    case 'models':
    case 'ls-models': {
      const { resolveClient, listRemoteModels } = require('../src/llm');
      const { readConfig } = require('../src/config');
      let client;
      try {
        client = resolveClient();
      } catch (e) {
        ui.error(e.message, e.hint);
        process.exit(1);
      }
      const sp = ui.createSpinner(`asking ${client.provider.label} which models exist`).start();
      const ids = await listRemoteModels(client);
      sp.stop();
      if (!ids.length) {
        ui.warn('Provider returned no model list. Type one manually: reo model <id>');
        return;
      }
      const cfg = readConfig();
      ui.blank();
      console.log(ui.rule(`${ids.length} models · ${client.provider.label}`));
      console.log(
        ui.table(
          ['', 'model id'],
          ids.sort((a, b) => a.localeCompare(b)).map((id) => [id === cfg.model ? theme.brand('●') : ' ', theme.text(id)])
        )
      );
      ui.blank();
      ui.info('Switch with: reo model <id>   ·   auto-pick a working one: reo heal');
      ui.blank();
      return;
    }

    case 'heal':
    case 'fix-model': {
      const { resolveClient, findVerifiedModel } = require('../src/llm');
      const { updateConfig, rememberModel, lastGoodModel } = require('../src/config');
      let client;
      try {
        client = resolveClient();
      } catch (e) {
        ui.error(e.message, e.hint);
        process.exit(1);
      }
      const sp = ui.createSpinner('testing models that exist on your key').start();
      const found = await findVerifiedModel(client, { prefer: lastGoodModel(client.providerId), limit: 3 });
      sp.stop();
      if (!found.model) {
        ui.error('No working model found on this key.');
        for (const t of found.tried || []) console.log('    ' + theme.faint(t.id + ' → ' + t.error));
        if (found.available?.length) ui.info('Available ids: ' + found.available.slice(0, 10).join(', '));
        ui.info('Run `reo models` to inspect, or `reo connect` to change provider.');
        process.exit(1);
      }
      const pick = found;
      updateConfig({ model: pick.model });
      rememberModel(client.providerId, pick.model);
      ui.success(`Model set to ${theme.text(pick.model)} ${theme.faint('(' + pick.source + ')')}`);
      return;
    }

    case 'update': {
      const { runShell } = require('../src/tools');
      ui.info('Updating Reo Code…');
      const npm = await runShell('npm install -g reo-code@latest', { timeout: 240000 });
      if (npm.code === 0) {
        ui.success('Updated via npm.');
      } else {
        const git = await runShell('git pull --ff-only', { cwd: __dirname + '/..', timeout: 120000 });
        git.code === 0 ? ui.success('Updated via git.') : ui.warn('Update failed — see README for manual steps.');
      }
      return;
    }

    case 'ask':
    case 'run':
    case 'exec': {
      const task = argv._.slice(1).join(' ');
      if (!task) {
        ui.error('Usage: reo "<task>"');
        process.exit(1);
      }
      return oneShot(task);
    }

    default: {
      // `reo "make a todo app"` or bare `reo`
      if (cmd && argv._.length) return oneShot(argv._.join(' '));
      // Half-set-up state: config names a provider whose key is gone. Don't
      // silently re-run the wizard (it needs flags when there's no tty) — say
      // exactly what's wrong, because the provider would just answer 401.
      const cfgPre = require('../src/config').readConfig();
      if (cfgPre.provider && cfgPre.model && !isConfigured()) {
        ui.blank();
        ui.error(
          `Config points at ${cfgPre.provider}, but no API key is saved for it.`,
          'That is why the provider answers HTTP 401 (missing authentication header).'
        );
        ui.blank();
        console.log('  ' + theme.muted('Fix in one step: ') + theme.bold(theme.brand('reo connect')) + theme.muted('   ·   paste a key, provider + model re-sync automatically'));
        ui.blank();
        process.exit(1);
      }
      if (!isConfigured()) {
        ui.blank();
        console.log(ui.banner({ subtitle: 'first run · 60 seconds' }));
        ui.blank();
        ui.info('Let\'s connect your API provider. No subscription — a free Groq key works.');
        ui.blank();
        const res = await runSetup({ provider: argv.provider, apiKey: argv.key, model: argv.model });
        if (!res.ok) process.exit(1);
      }
      const { startRepl } = require('../src/repl');
      await startRepl();
      return;
    }
  }
}

async function oneShot(task) {
  const { isConfigured, runSetup } = require('../src/setup');
  if (!isConfigured()) {
    ui.warn('Run `reo setup` first. Starting it now…');
    const r = await runSetup({});
    if (!r.ok) process.exit(1);
  }
  const { runAgent } = require('../src/agent');
  const { readConfig } = require('../src/config');
  const cfg = readConfig();
  if (argv.yes) require('../src/config').updateConfig({ agent: { approveMode: 'auto' } });

  const tty = ui.isTTY();
  const messages = [{ role: 'user', content: task }];
  let wroteAny = false;
  const hooks = {
    onAssistantDelta: (t) => {
      wroteAny = true;
      process.stdout.write(t);
    },
    onToolStart: ({ name, args }) => {
      if (tty) process.stderr.write(theme.faint(`\n⚙ ${name} ${JSON.stringify(args).slice(0, 80)}\n`));
    },
    onToolEnd: () => {},
    onFinal: () => {},
    approve: async (req) => {
      const ok = await ui.confirm(`\nDangerous command:\n  ${req.detail}\nRun it?`, { defaultValue: false });
      return ok;
    },
    askUser: async ({ question, options }) => {
      if (options && options.length) {
        const sel = await ui.select(question, options.map((o) => ({ label: o, value: o })));
        return sel.value;
      }
      return ui.ask(question);
    },
    onTunnel: (t) => process.stderr.write(`\n🔗 ${t.url}\n`),
  };

  try {
    await runAgent({ messages, cwd: process.cwd(), hooks, maxSteps: cfg.agent.maxSteps });
    if (!wroteAny) process.stdout.write('\n');
    process.stdout.write('\n');
  } catch (e) {
    process.stderr.write(theme.error('\n✖ ' + e.message + '\n'));
    if (e.hint) process.stderr.write(theme.muted(e.hint + '\n'));
    process.exit(1);
  }
}

main().catch((e) => {
  if (process.env.REO_DEBUG) console.error(e);
  ui.error(e.message || String(e));
  process.exit(1);
});
