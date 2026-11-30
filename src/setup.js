'use strict';
/**
 * Reo Code — first-run setup wizard
 * One command: pick provider → paste key → pick model → verified → ready.
 */

const os = require('os');
const fs = require('fs');
const { theme } = require('./theme');
const ui = require('./ui');
const { ORDER, getProvider, recommendedModel } = require('./providers');
const {
  paths,
  readConfig,
  updateConfig,
  setSecret,
  getSecret,
  readEnvFile,
  maskSecret,
  rememberModel,
} = require('./config');
const {
  resolveClient,
  ping,
  listRemoteModels,
  pickWorkingModel,
  findVerifiedModel,
  normalizeModelId,
  ReoError,
} = require('./llm');
const { runShell } = require('./tools');

function providerOptions() {
  return ORDER.map((id) => {
    const p = getProvider(id);
    return { label: p.label, description: p.tagline, value: id };
  });
}

async function checkEnvironment({ quiet = false } = {}) {
  const checks = [];
  checks.push({ name: 'Node.js', ok: Number(process.versions.node.split('.')[0]) >= 18, detail: process.version });
  const ssh = await runShell('command -v ssh || true', { timeout: 4000 });
  checks.push({ name: 'ssh (pinggy tunnels)', ok: !!ssh.out.trim(), detail: ssh.out.trim() || 'missing — apt-get install -y openssh-client' });
  const rg = await runShell('command -v rg || true', { timeout: 4000 });
  checks.push({ name: 'ripgrep (fast search)', ok: !!rg.out.trim(), detail: rg.out.trim() || 'optional — apt-get install -y ripgrep' });
  const gitV = await runShell('command -v git || true', { timeout: 4000 });
  checks.push({ name: 'git', ok: !!gitV.out.trim(), detail: gitV.out.trim() || 'optional' });
  if (!quiet) {
    for (const c of checks) {
      console.log(ui.line(c.ok ? ui.sym.ok : ui.sym.warn, theme.text(c.name), theme.faint(c.detail)));
    }
  }
  return checks;
}

async function installOptionalDeps() {
  const missing = await runShell('command -v rg >/dev/null || echo rg; command -v ssh >/dev/null || echo ssh', { timeout: 5000 });
  const list = missing.out.split('\n').filter(Boolean);
  if (!list.length) return;
  const yes = await ui.confirm(`Install missing tools for best experience (${list.join(', ')})?`, { defaultValue: true });
  if (!yes) return;
  const pkgs = list.map((x) => (x === 'rg' ? 'ripgrep' : 'openssh-client')).join(' ');
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cmd = `${isRoot ? '' : 'sudo '}apt-get update -qq && ${isRoot ? '' : 'sudo '}apt-get install -y -qq ${pkgs}`;
  const sp = ui.createSpinner('installing ' + pkgs).start();
  const res = await runShell(cmd, { timeout: 240000 });
  sp.stop();
  if (res.code === 0) ui.success('Installed ' + pkgs);
  else ui.warn('Could not auto-install — run manually: ' + cmd);
}

/**
 * Main wizard.
 * @param {{reset?:boolean, provider?:string, apiKey?:string, model?:string, baseUrl?:string, skipPrompt?:boolean}} opts
 */
async function runSetup(opts = {}) {
  ui.blank();
  console.log(ui.banner({ subtitle: 'one-time setup · takes ~60 seconds' }));
  ui.blank();

  if (opts.reset) {
    // keep history, wipe provider identity
    updateConfig({ provider: null, model: null, baseUrl: null });
    ui.info('Cleared previous provider settings.');
  }

  console.log(ui.rule('machine check'));
  await checkEnvironment();
  ui.blank();

  const interactive = opts.forceInteractive || (ui.isTTY() && !opts.skipPrompt);
  const fullySpecified = !!(opts.provider && opts.apiKey && opts.model);

  // ---- name (optional, only first run) ----
  const existing = readConfig();
  if (!existing.name && interactive) {
    const nm = await ui.ask('What should I call you? (optional)', { defaultValue: '' });
    if (nm) updateConfig({ name: nm });
  }

  // ---- provider ----
  console.log(ui.rule('choose your brain'));
  ui.info('No subscription needed — Groq and Google Gemini both have free tiers (no card).');
  ui.blank();

  let providerId = opts.provider;
  if (!providerId && !interactive) {
    ui.error('No provider given. Usage: reo setup --provider groq --key <KEY> --model <MODEL>');
    return { ok: false };
  }
  if (!providerId) {
    const sel = await ui.select('Which API provider do you want to use?', providerOptions(), { defaultValue: 0 });
    providerId = sel.value;
  }
  const provider = getProvider(providerId);
  if (!provider) {
    ui.error('Unknown provider: ' + providerId);
    return { ok: false };
  }
  ui.blank();
  console.log(
    `  ${ui.sym.check} Using ${theme.bold(theme.brandSoft(provider.label))} ${theme.faint('· ' + provider.tagline)}`
  );

  // ---- base url for custom ----
  let baseUrl = opts.baseUrl || process.env.REO_BASE_URL || provider.baseUrl;
  if (providerId === 'custom') {
    baseUrl =
      opts.baseUrl ||
      (interactive ? await ui.ask('Base URL (e.g. http://localhost:11434/v1)', { defaultValue: 'http://localhost:11434/v1' }) : '');
    if (!/^https?:\/\//.test(baseUrl)) {
      ui.error('Base URL must start with http:// or https://');
      return { ok: false };
    }
  }

  // ---- api key ----
  ui.blank();
  console.log(ui.rule('api key'));
  const existingKey = getSecret(provider.keyEnv);
  let apiKey = opts.apiKey;
  if (!apiKey && existingKey && interactive) {
    const reuse = await ui.confirm(`Found a saved ${provider.label} key (${maskSecret(existingKey)}). Use it?`, { defaultValue: true });
    if (reuse) apiKey = existingKey;
  }
  if (!apiKey) {
    if (provider.docs) ui.info(provider.keyHint + '  →  ' + theme.info(provider.docs));
    else ui.info(provider.keyHint);
    if (!interactive) {
      ui.error('No API key given.', 'Run `reo setup` interactively, or pass --key <KEY>.');
      return { ok: false };
    }
    apiKey = await ui.ask(`Paste your ${provider.label} API key`, { mask: true });
    if (!apiKey) {
      ui.error('No key entered. Run `reo setup` again when you have one.');
      return { ok: false };
    }
    if (provider.keyPrefix && !apiKey.startsWith(provider.keyPrefix) && interactive) {
      ui.warn(`That key doesn't look like a ${provider.label} key (usually starts with "${provider.keyPrefix}").`);
      const cont = await ui.confirm('Continue anyway?', { defaultValue: false });
      if (!cont) return { ok: false };
    }
    setSecret(provider.keyEnv, apiKey);
    ui.success('Key saved to ' + theme.faint(paths.env) + theme.faint(' (chmod 600)'));
  } else if (apiKey && apiKey !== existingKey) {
    setSecret(provider.keyEnv, apiKey);
  }

  // ---- model ----
  ui.blank();
  console.log(ui.rule('model'));
  let model = opts.model || (readConfig().provider === providerId ? readConfig().model : null);

  const probeClient = { providerId, provider, apiKey, baseUrl: baseUrl.replace(/\/$/, ''), model: 'probe' };
  let remote = [];
  if (interactive) {
    const sp = ui.createSpinner('fetching available models').start();
    remote = await listRemoteModels(probeClient);
    sp.stop(remote.length ? `  ${ui.sym.check} ${remote.length} models available` : undefined);
  }

  if (!model && interactive) {
    // Live list first (only ids that actually exist right now), curated after.
    const live = new Set(remote.map((m) => m.toLowerCase()));
    const curated = (provider.models || []).filter((m) => m.id !== 'custom');
    const options = [];

    for (const m of curated) {
      const exists = live.has(normalizeModelId(m.id).toLowerCase());
      options.push({
        label: m.label + (remote.length && !exists ? theme.faint('  (not on your key)') : ''),
        description: m.id,
        value: m.id,
      });
    }
    if (remote.length) {
      const extra = remote.filter((id) => !curated.some((m) => normalizeModelId(m.id).toLowerCase() === id.toLowerCase()));
      for (const id of extra.slice(0, 10)) options.push({ label: id, description: 'live', value: id });
      if (extra.length > 10) options.push({ label: `More… (search all ${remote.length})`, value: '__more__' });
    }
    options.push({ label: 'Type a model id manually', value: '__custom__' });

    if (!remote.length) {
      ui.warn('Could not fetch the live model list — curated ids only (a retired id will auto-heal later).');
    }

    const sel = await ui.select('Pick a model', options, { defaultValue: 0 });
    if (sel.value === '__custom__') {
      model = await ui.ask('Model id', { defaultValue: recommendedModel(providerId) || '' });
    } else if (sel.value === '__more__') {
      const q = await ui.ask('Search models (blank = show all)');
      const filtered = remote.filter((m) => !q || m.toLowerCase().includes(q.toLowerCase())).slice(0, 40);
      const sel2 = await ui.select('Model', filtered.map((id) => ({ label: id, value: id })));
      model = sel2.value;
    } else {
      model = sel.value;
    }
  }
  if (model) model = normalizeModelId(model);
  if (!model) model = recommendedModel(providerId) || (remote[0] && normalizeModelId(remote[0]));
  if (!model) {
    ui.error('No model selected.');
    return { ok: false };
  }

  // ---- verify ----
  ui.blank();
  console.log(ui.rule('verify connection'));
  const verifyClient = { providerId, provider, apiKey, baseUrl: baseUrl.replace(/\/$/, ''), model };
  const sp = ui.createSpinner(`testing ${provider.label} with ${model}`).start();
  let verdict;
  try {
    // 5xx / timeouts are usually a blip on a busy provider: retry before alarming.
    let attempts = 0;
    for (;;) {
      try {
        verdict = await ping(verifyClient);
        break;
      } catch (e) {
        const transient = e.retryable || e.code === 'timeout' || (e.status >= 500 && e.status < 600);
        // a timeout already cost us 20s of silence — retry once; 5xx retries twice
        const budget = e.code === 'timeout' ? 1 : 2;
        if (!transient || attempts >= budget) throw e;
        attempts++;
        sp.update(`testing ${provider.label} with ${model} — ${e.code === 'timeout' ? 'no answer' : 'provider busy'}, retry ${attempts}/${budget}`);
        await new Promise((r) => setTimeout(r, 2000 * attempts));
      }
    }
    sp.stop();
    ui.success(`Connected in ${verdict.ms}ms` + (verdict.sample ? theme.faint(` · "${verdict.sample}"`) : ''));
  } catch (err) {
    sp.stop();
    ui.error(err instanceof ReoError ? err.message : String(err.message));
    if (err && err.detail) console.log('    ' + theme.faint('provider said: ' + String(err.detail).slice(0, 200)));
    if (err.hint) for (const h of String(err.hint).split('\n')) console.log('    ' + theme.muted(h));

    // self-heal: verify candidates for real, so we never save a doomed id.
    // Also worth a shot for timeouts/5xx — a lighter model often gets through.
    const maybeTransient = err && (err.status === 404 || err.code === 'timeout' || (err.status >= 500 && err.status < 600));
    if (maybeTransient && interactive) {
      const wants = await ui.confirm('Try other models that work on your key?', { defaultValue: true });
      if (wants) {
        const sp2 = ui.createSpinner('testing models that exist on your key').start();
        const found = await findVerifiedModel(verifyClient, { prefer: model, limit: 3 });
        sp2.stop();
        const pick = found.model ? { model: found.model, available: found.available } : { model: null, available: found.available, tried: found.tried };
        if (pick.model) {
          model = pick.model;
          verifyClient.model = model;
          try {
            verdict = await ping(verifyClient);
            ui.success(`Recovered with ${theme.text(model)} · ${verdict.ms}ms`);
            updateConfig({ provider: providerId, model, baseUrl });
            rememberModel(providerId, model);
            console.log(
              ui.box(
                [
                  theme.bold(theme.brandSoft('Setup complete')) + theme.faint('  ·  fixed automatically'),
                  '',
                  `${theme.muted('provider')}   ${theme.text(provider.label)}`,
                  `${theme.muted('model')}      ${theme.text(model)} ${theme.faint('(verified)')}`,
                  '',
                  theme.muted('Run ') + theme.bold(theme.brand('reo')) + theme.muted(' to start chatting.'),
                ],
                { title: 'reo' }
              )
            );
            ui.blank();
            return { ok: true, provider: providerId, model, baseUrl, healed: true };
          } catch (e2) {
            ui.error('Still failing: ' + e2.message);
            if (pick.tried?.length) {
              for (const t of pick.tried) ui.info(`${t.id} → ${t.error}`);
            }
            if (pick.tried?.length) for (const t of pick.tried) ui.info(`${t.id} → ${t.error}`);
            if (pick.available?.length) {
              ui.info('Models your key can use: ' + pick.available.slice(0, 12).join(', '));
            }
            ui.info('Pick one manually: reo model <id>');
            ui.info('Pick one manually: reo model <id>');
          }
        } else {
          ui.warn('None of the listed models answered — check the API key or network.');
          if (pick.tried?.length) for (const t of pick.tried) ui.info(`${t.id} → ${t.error}`);
          if (pick.available?.length) ui.info('Available ids: ' + pick.available.slice(0, 10).join(', '));
        }
      }
    }

    if (err.code === 'timeout') {
      ui.info('Nothing was saved. If this keeps happening, try a lighter model: reo setup → gemini-flash-lite-latest');
    } else if (err.status >= 500) {
      ui.info('Nothing was saved. Providers return 5xx when they are briefly overloaded — run `reo setup` again in a minute.');
    }
    const saveAnyway = interactive
      ? await ui.confirm('Save anyway? (reo will retry at chat time, but it will likely fail)', { defaultValue: false })
      : false;
    if (!saveAnyway) return { ok: false };
    verdict = { ok: false };
  }

  // ---- persist ----
  updateConfig({
    provider: providerId,
    model,
    baseUrl,
    agent: { maxSteps: 40 },
  });
  if (verdict && verdict.ok) rememberModel(providerId, model);

  // ---- extras ----
  if (interactive && !fullySpecified) {
    ui.blank();
    console.log(ui.rule('finishing touches'));
    await installOptionalDeps();
    ui.blank();
    ui.info('Tip: `reo web` opens a browser dashboard · `reo` starts the terminal agent');
  }

  ui.blank();
  console.log(
    ui.box(
      [
        theme.bold(theme.brandSoft('Setup complete')) + theme.faint('  ·  you are ready to build'),
        '',
        `${theme.muted('provider')}   ${theme.text(provider.label)}`,
        `${theme.muted('model')}      ${theme.text(model)}`,
        `${theme.muted('config')}     ${theme.faint(paths.config)}`,
        '',
        theme.muted('Run ') + theme.bold(theme.brand('reo')) + theme.muted(' to start chatting.'),
      ],
      { title: 'reo' }
    )
  );
  ui.blank();

  return { ok: true, provider: providerId, model, baseUrl };
}

function isConfigured() {
  const cfg = readConfig();
  if (!cfg.provider || !cfg.model) return false;
  const p = getProvider(cfg.provider);
  if (!p) return false;
  if (cfg.provider === 'custom') return true;
  return !!(getSecret(p.keyEnv) || process.env[p.keyEnv]);
}

module.exports = { runSetup, isConfigured, checkEnvironment, providerOptions };
