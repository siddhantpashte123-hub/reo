'use strict';
/**
 * Reo Code — terminal UI kit
 * Zero dependencies: box drawing, banners, spinners, live renderer, markdown.
 */

const readline = require('readline');
const { theme, visibleLength, truncate, padEnd, center, wrap, useColor } = require('./theme');
const { VERSION } = require('./version');

const WIDE = process.stdout.columns && process.stdout.columns >= 76;

function termWidth(max = 100) {
  const w = process.stdout.columns || 80;
  return Math.min(max, Math.max(56, w - 2));
}

/* ------------------------------------------------------------------ */
/* Boxes                                                               */
/* ------------------------------------------------------------------ */

function box(lines, opts = {}) {
  const width = opts.width || termWidth(opts.maxWidth);
  const color = opts.color || theme.border;
  const title = opts.title ? theme.brand(theme.bold(' ' + opts.title + ' ')) : '';
  const innerMax = width - 4;

  const body = [];
  for (const l of lines) {
    for (const wl of wrap(l, innerMax)) body.push(wl);
  }

  const topLeft = '╭';
  const topRight = '╮';
  const bottomLeft = '╰';
  const bottomRight = '╯';

  let top;
  if (title) {
    const titleLen = visibleLength(title);
    const fill = Math.max(0, width - 2 - titleLen);
    top = color(topLeft) + color('─') + title + color('─'.repeat(fill)) + color(topRight);
  } else {
    top = color(topLeft + '─'.repeat(width - 2) + topRight);
  }
  const bottom = color(bottomLeft + '─'.repeat(width - 2) + bottomRight);

  const rows = body.map((l) => {
    const padded = padEnd(l, innerMax);
    return color('│') + ' ' + padded + ' ' + color('│');
  });

  return [top, ...rows, bottom].join('\n');
}

function rule(title = '', width = termWidth()) {
  if (!title) return theme.border('─'.repeat(width));
  const t = ' ' + theme.brand(theme.bold(title)) + ' ';
  const remaining = width - visibleLength(t);
  const left = Math.floor(remaining / 2);
  return theme.border('─'.repeat(Math.max(0, left))) + t + theme.border('─'.repeat(Math.max(0, remaining - left)));
}

/* ------------------------------------------------------------------ */
/* Brand art                                                           */
/* ------------------------------------------------------------------ */

const LOGO_SMALL = [
  '  ██████╗ ███████╗ ██████╗ ',
  '  ██╔══██╗██╔════╝██╔═══██╗',
  '  ██████╔╝█████╗  ██║   ██║',
  '  ██╔══██╗██╔══╝  ██║   ██║',
  '  ██║  ██║███████╗╚██████╔╝',
  '  ╚═╝  ╚═╝╚══════╝ ╚═════╝ ',
];

function logoLines(colorFn = theme.brand) {
  return LOGO_SMALL.map((l) => colorFn(l));
}

function banner({ subtitle = 'your VPS. your model. your code.', compact = false } = {}) {
  const w = termWidth(78);
  const lines = [];
  if (!compact) {
    for (const l of LOGO_SMALL) lines.push(theme.brand(theme.bold(l)));
    lines.push('');
  }
  lines.push(
    theme.bold(theme.brandSoft('Reo Code')) +
      theme.muted(`  v${VERSION}`) +
      theme.faint('  ·  ' + subtitle)
  );
  return box(lines, { width: w, color: theme.border, maxWidth: 78 });
}

function wordmark() {
  return theme.brand(theme.bold('✻ Reo')) + theme.muted(' Code');
}

/* ------------------------------------------------------------------ */
/* Status symbols                                                      */
/* ------------------------------------------------------------------ */

const sym = {
  ok: theme.success('✔'),
  err: theme.error('✖'),
  warn: theme.warn('▲'),
  info: theme.info('ℹ'),
  bullet: theme.brand('•'),
  arrow: theme.brand('→'),
  dot: theme.faint('·'),
  tool: theme.accent('⚙'),
  check: theme.success('✓'),
  cross: theme.error('✗'),
  pointer: theme.brand('❯'),
  block: theme.faint('▌'),
};

function line(icon, text, extra = '') {
  return `  ${icon} ${text}${extra ? ' ' + extra : ''}`;
}

function success(msg) {
  console.log(line(sym.ok, theme.text(msg)));
}
function error(msg, hint) {
  console.log(line(sym.err, theme.error(msg)));
  if (hint) console.log('    ' + theme.muted(hint));
}
function warn(msg) {
  console.log(line(sym.warn, theme.warn(msg)));
}
function info(msg) {
  console.log(line(sym.info, theme.muted(msg)));
}
function step(msg) {
  console.log(line(sym.bullet, theme.text(msg)));
}
function blank() {
  console.log('');
}

/* ------------------------------------------------------------------ */
/* Spinner                                                             */
/* ------------------------------------------------------------------ */

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

function createSpinner(label = 'working') {
  let i = 0;
  let timer = null;
  let text = label;
  const enabled = useColor && process.stderr.isTTY;
  return {
    start(next) {
      if (next) text = next;
      if (!enabled) {
        process.stderr.write(theme.muted(`  … ${text}\n`));
        return this;
      }
      timer = setInterval(() => {
        process.stderr.write('\r\x1b[2K' + '  ' + theme.brand(FRAMES[i++ % FRAMES.length]) + ' ' + theme.muted(text));
      }, 80);
      timer.unref?.();
      return this;
    },
    update(next) {
      text = next;
      return this;
    },
    stop(final) {
      if (timer) {
        clearInterval(timer);
        timer = null;
        if (enabled) process.stderr.write('\r\x1b[2K');
      }
      if (final) process.stderr.write('  ' + final + '\n');
      return this;
    },
  };
}

async function withSpinner(label, fn) {
  const s = createSpinner(label).start();
  try {
    const out = await fn(s);
    s.stop();
    return out;
  } catch (e) {
    s.stop(theme.error('✖ ' + label));
    throw e;
  }
}

/* ------------------------------------------------------------------ */
/* Markdown-ish renderer for assistant output                          */
/* ------------------------------------------------------------------ */

function renderInline(text) {
  // bold, inline code, links — order matters, keep it simple and safe.
  let out = String(text);
  out = out.replace(/`([^`]+)`/g, (_, code) => theme.brandSoft(code));
  out = out.replace(/\*\*([^*]+)\*\*/g, (_, b) => theme.bold(b));
  out = out.replace(/(^|[\s(])\*([^*\n]+)\*/g, (_, pre, it) => pre + theme.italic(it));
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, (_, label, url) => theme.info(label) + theme.faint(' (' + url + ')'));
  return out;
}

function renderMarkdown(md, width = termWidth()) {
  const lines = String(md).split('\n');
  const out = [];
  let inCode = false;
  let codeLang = '';
  for (const raw of lines) {
    const fence = raw.match(/^\s*```\s*([\w+-]*)/);
    if (fence) {
      if (!inCode) {
        inCode = true;
        codeLang = fence[1] || '';
        if (codeLang) out.push(theme.faint('  ┌ ' + codeLang));
      } else {
        inCode = false;
        codeLang = '';
        out.push(theme.faint('  └'));
      }
      continue;
    }
    if (inCode) {
      out.push(theme.faint('  │ ') + theme.text(raw));
      continue;
    }
    const h = raw.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      const t = h[2];
      out.push(h[1].length <= 2 ? theme.bold(theme.brand(t)) : theme.bold(t));
      continue;
    }
    const li = raw.match(/^(\s*)[-*+]\s+(.*)$/);
    if (li) {
      out.push(li[1] + theme.brand('• ') + renderInline(li[2]));
      continue;
    }
    const ol = raw.match(/^(\s*)(\d+)\.\s+(.*)$/);
    if (ol) {
      out.push(ol[1] + theme.brand(ol[2] + '. ') + renderInline(ol[3]));
      continue;
    }
    if (/^\s*>\s?/.test(raw)) {
      out.push(theme.faint('│ ') + theme.muted(renderInline(raw.replace(/^\s*>\s?/, ''))));
      continue;
    }
    if (/^\s*([-*_]\s*){3,}$/.test(raw)) {
      out.push(theme.faint('─'.repeat(Math.min(40, width))));
      continue;
    }
    out.push(renderInline(raw));
  }
  return out.join('\n');
}

/* ------------------------------------------------------------------ */
/* Input helpers                                                       */
/* ------------------------------------------------------------------ */

function isTTY() {
  return process.stdin.isTTY && process.stdout.isTTY;
}

function createRL() {
  return readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
}

async function ask(question, { defaultValue = '', mask = false } = {}) {
  const suffix = defaultValue ? theme.faint(` (${defaultValue})`) : '';
  const prompt = `  ${theme.brand('❯')} ${theme.text(question)}${suffix} `;

  // non-interactive (installer piped, CI): read one line, never hang
  if (!process.stdin.isTTY) {
    const rl = createRL();
    process.stdout.write(prompt + '\n');
    return new Promise((resolve) => {
      let settled = false;
      const finish = (ans) => {
        if (settled) return;
        settled = true;
        resolve((ans || '').trim() || defaultValue);
      };
      rl.on('close', () => finish(''));
      rl.question(prompt, (ans) => {
        rl.close();
        finish(ans);
      });
    });
  }

  // interactive: raw-mode line reader so it composes cleanly with select()
  return new Promise((resolve) => {
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    let buf = '';
    const render = () => {
      // redraw a single line: prompt + (masked) buffer
      process.stdout.write('\r\x1b[2K' + prompt + (mask ? '•'.repeat(buf.length) : buf));
    };
    process.stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();

    const finish = () => {
      stdin.removeListener('data', onData);
      stdin.setRawMode?.(wasRaw || false);
      stdin.pause();
      process.stdout.write('\n');
      resolve(buf.trim() || defaultValue);
    };

    const onData = (chunk) => {
      for (const key of parseKeys(chunk)) {
        if (key === 'ctrlc') {
          stdin.removeListener('data', onData);
          stdin.setRawMode?.(wasRaw || false);
          stdin.pause();
          process.stdout.write('\n');
          process.emit('SIGINT');
          return;
        } else if (key === 'enter') {
          return finish();
        } else if (key === 'space') {
          buf += ' ';
          render();
        } else if (key.startsWith('char:')) {
          const ch = key.slice(5);
          if (ch === '\u007f' || ch === '\b') {
            buf = buf.slice(0, -1);
            render();
          } else if (ch === '\u0004') {
            return finish();
          } else if (ch >= ' ') {
            buf += ch;
            render();
          }
        }
      }
    };
    stdin.on('data', onData);
  });
}

async function confirm(question, { defaultValue = true } = {}) {
  const hint = defaultValue ? 'Y/n' : 'y/N';
  const ans = await ask(`${question} ${theme.faint('[' + hint + ']')}`);
  if (!ans) return defaultValue;
  return /^y(es)?$/i.test(ans.trim());
}


/** Split a raw stdin chunk into logical key presses (bundled keys included). */
function parseKeys(chunk) {
  const s = chunk.toString();
  const keys = [];
  let i = 0;
  while (i < s.length) {
    if (s[i] === '\u001b') {
      if (s.startsWith('\u001b[A', i) || s.startsWith('\u001bOA', i)) {
        keys.push('up');
        i += 3;
      } else if (s.startsWith('\u001b[B', i) || s.startsWith('\u001bOB', i)) {
        keys.push('down');
        i += 3;
      } else if (s.startsWith('\u001b[', i)) {
        i += 3; // ignore other sequences (home/end/delete)
      } else {
        i += 1;
      }
    } else if (s[i] === '\r' || s[i] === '\n') {
      keys.push('enter');
      i += 1;
    } else if (s[i] === ' ') {
      keys.push('space');
      i += 1;
    } else if (s[i] === '\u0003') {
      keys.push('ctrlc');
      i += 1;
    } else {
      keys.push('char:' + s[i]);
      i += 1;
    }
  }
  return keys;
}

/**
 * Interactive arrow-key select. Falls back to a numbered prompt when stdin
 * is not a TTY (e.g. piped installs).
 */
async function select(question, options, { defaultValue = 0, hint = '↑↓ move · enter select' } = {}) {
  if (!isTTY()) {
    console.log(`  ${theme.text(question)}`);
    options.forEach((o, i) => {
      console.log(`   ${i + 1}) ${o.label}${o.description ? theme.faint(' — ' + o.description) : ''}`);
    });
    const ans = await ask('Number', { defaultValue: String(defaultValue + 1) });
    const idx = Math.max(0, Math.min(options.length - 1, parseInt(ans, 10) - 1 || 0));
    return { index: idx, value: options[idx].value ?? options[idx].label };
  }

  return new Promise((resolve) => {
    let cursor = defaultValue;
    let firstRender = true;
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode?.(true);
    stdin.resume();

    const render = () => {
      if (!firstRender) {
        // move up and clear previous block
        process.stdout.write(`\x1b[${options.length + 2}A`);
      }
      firstRender = false;
      process.stdout.write(`\x1b[2K  ${theme.brand('◆')} ${theme.bold(theme.text(question))}\n`);
      options.forEach((o, i) => {
        const active = i === cursor;
        const pointer = active ? theme.brand('❯') : ' ';
        const label = active ? theme.bold(theme.brandSoft(o.label)) : theme.text(o.label);
        const desc = o.description ? theme.faint('  ' + o.description) : '';
        process.stdout.write(`\x1b[2K  ${pointer} ${label}${desc}\n`);
      });
      process.stdout.write(`\x1b[2K  ${theme.faint(hint)}\n`);
    };

    const cleanup = () => {
      stdin.removeListener('data', onData);
      stdin.setRawMode?.(wasRaw || false);
      stdin.pause();
    };

    const onData = (chunk) => {
      for (const key of parseKeys(chunk)) {
        if (key === 'ctrlc') {
          cleanup();
          process.stdout.write('\n');
          process.exit(130);
        }
        if (key === 'up' || key === 'char:k') {
          cursor = (cursor - 1 + options.length) % options.length;
          render();
        } else if (key === 'down' || key === 'char:j') {
          cursor = (cursor + 1) % options.length;
          render();
        } else if (key === 'enter') {
          cleanup();
          process.stdout.write(`\x1b[1A\x1b[2K`);
          const o = options[cursor];
          process.stdout.write(`  ${theme.success('✔')} ${theme.bold(theme.text(question))} ${theme.brand(o.label)}\n`);
          resolve({ index: cursor, value: o.value ?? o.label });
          return;
        } else if (/^char:[1-9]$/.test(key) && Number(key.slice(5)) <= options.length) {
          cursor = Number(key.slice(5)) - 1;
          render();
        }
      }
    };

    render();
    stdin.on('data', onData);
  });
}

async function multiSelect(question, options, { defaultValue = [] } = {}) {
  if (!isTTY()) {
    const ans = await ask(question + ' (comma separated numbers)', {
      defaultValue: defaultValue.map((i) => i + 1).join(','),
    });
    const idx = ans
      .split(',')
      .map((s) => parseInt(s.trim(), 10) - 1)
      .filter((n) => n >= 0 && n < options.length);
    return { indices: idx, values: idx.map((i) => options[i].value ?? options[i].label) };
  }
  return new Promise((resolve) => {
    const chosen = new Set(defaultValue);
    let cursor = 0;
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode?.(true);
    stdin.resume();
    let first = true;
    const render = () => {
      if (!first) process.stdout.write(`\x1b[${options.length + 2}A`);
      first = false;
      process.stdout.write(`\x1b[2K  ${theme.brand('◆')} ${theme.bold(theme.text(question))}\n`);
      options.forEach((o, i) => {
        const box = chosen.has(i) ? theme.success('◉') : theme.faint('◯');
        const pointer = i === cursor ? theme.brand('❯') : ' ';
        const label = i === cursor ? theme.bold(theme.text(o.label)) : theme.text(o.label);
        process.stdout.write(`\x1b[2K  ${pointer} ${box} ${label}\n`);
      });
      process.stdout.write(`\x1b[2K  ${theme.faint('space toggle · enter confirm')}\n`);
    };
    const cleanup = () => {
      stdin.removeListener('data', onData);
      stdin.setRawMode?.(wasRaw || false);
      stdin.pause();
    };
    const onData = (chunk) => {
      for (const key of parseKeys(chunk)) {
        if (key === 'ctrlc') {
          cleanup();
          process.stdout.write('\n');
          process.exit(130);
        } else if (key === 'up' || key === 'char:k') {
          cursor = (cursor - 1 + options.length) % options.length;
          render();
        } else if (key === 'down' || key === 'char:j') {
          cursor = (cursor + 1) % options.length;
          render();
        } else if (key === 'space') {
          if (chosen.has(cursor)) chosen.delete(cursor);
          else chosen.add(cursor);
          render();
        } else if (key === 'enter') {
          cleanup();
          process.stdout.write(`\x1b[1A\x1b[2K  ${theme.success('✔')} ${theme.text(question)} ${theme.brand([...chosen].sort().map((i) => options[i].label).join(', '))}\n`);
          const idx = [...chosen].sort((a, b) => a - b);
          resolve({ indices: idx, values: idx.map((i) => options[i].value ?? options[i].label) });
          return;
        }
      }
    };
    render();
    stdin.on('data', onData);
  });
}

/* ------------------------------------------------------------------ */
/* Tables                                                              */
/* ------------------------------------------------------------------ */

function table(headers, rows, { pad = 2 } = {}) {
  const widths = headers.map((h, i) =>
    Math.max(visibleLength(h), ...rows.map((r) => visibleLength(String(r[i] ?? ''))))
  );
  const out = [];
  out.push(theme.bold('  ' + headers.map((h, i) => padEnd(h, widths[i])).join(' '.repeat(pad))));
  out.push(theme.faint('  ' + widths.map((w) => '─'.repeat(w)).join(' '.repeat(pad))));
  for (const r of rows) {
    out.push('  ' + r.map((cell, i) => padEnd(String(cell ?? ''), widths[i])).join(' '.repeat(pad)));
  }
  return out.join('\n');
}

module.exports = {
  parseKeys,
  WIDE,
  termWidth,
  box,
  rule,
  logoLines,
  banner,
  wordmark,
  sym,
  line,
  success,
  error,
  warn,
  info,
  step,
  blank,
  createSpinner,
  withSpinner,
  renderMarkdown,
  renderInline,
  ask,
  confirm,
  select,
  multiSelect,
  table,
  isTTY,
  center,
  truncate,
  padEnd,
};
