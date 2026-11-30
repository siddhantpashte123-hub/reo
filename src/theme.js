'use strict';
/**
 * Reo Code — theme + colors
 * Claude-Code-like warm palette: peach/coral accent on dark charcoal.
 */

const useColor = process.env.NO_COLOR === undefined && process.stdout.isTTY;

const c = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const bg = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));

const colors = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  italic: '\x1b[3m',
  underline: '\x1b[4m',
  inverse: '\x1b[7m',
};

const theme = {
  // text
  text: c('38;5;252'),
  muted: c('38;5;244'),
  faint: c('38;5;240'),
  bold: (s) => (useColor ? `\x1b[1m${s}\x1b[0m` : s),
  dim: (s) => (useColor ? `\x1b[2m${s}\x1b[0m` : s),
  italic: (s) => (useColor ? `\x1b[3m${s}\x1b[0m` : s),
  underline: (s) => (useColor ? `\x1b[4m${s}\x1b[0m` : s),

  // brand — warm coral / peach, like Claude's orange
  brand: c('38;5;209'),
  brandSoft: c('38;5;216'),
  brandDeep: c('38;5;173'),
  brandBg: bg('48;5;209'),

  // semantic
  success: c('38;5;114'),
  error: c('38;5;203'),
  warn: c('38;5;221'),
  info: c('38;5;117'),
  accent: c('38;5;183'),

  // diff
  add: c('38;5;114'),
  addBg: bg('48;5;22'),
  del: c('38;5;203'),
  delBg: bg('48;5;52'),
  ctx: c('38;5;245'),

  // ui
  box: c('38;5;238'),
  border: c('38;5;238'),
  arrow: c('38;5;209'),
  pointer: c('38;5;209'),
  selected: c('38;5;223'),
  inverse: (s) => (useColor ? `\x1b[7m${s}\x1b[0m` : s),
  bgBrand: (s) => (useColor ? `\x1b[48;5;209;38;5;236m${s}\x1b[0m` : s),
  bgSelect: (s) => (useColor ? `\x1b[48;5;238m${s}\x1b[0m` : s),
  bgDark: (s) => (useColor ? `\x1b[48;5;235m${s}\x1b[0m` : s),
};

// Simple width-aware truncation (no external deps).
function visibleLength(str) {
  // strip ANSI escapes
  return String(str).replace(/\x1b\[[0-9;]*m/g, '').length;
}

function truncate(str, width) {
  const plain = String(str);
  if (visibleLength(plain) <= width) return plain;
  return plain.slice(0, Math.max(0, width - 1)) + '…';
}

function padEnd(str, width) {
  const pad = width - visibleLength(str);
  return pad > 0 ? str + ' '.repeat(pad) : str;
}

function padStart(str, width) {
  const pad = width - visibleLength(str);
  return pad > 0 ? ' '.repeat(pad) + str : str;
}

function center(str, width) {
  const total = width - visibleLength(str);
  if (total <= 0) return str;
  const left = Math.floor(total / 2);
  return ' '.repeat(left) + str + ' '.repeat(total - left);
}

// Wrap plain text into lines of max `width` visible chars.
function wrap(text, width) {
  const out = [];
  for (const rawLine of String(text).split('\n')) {
    if (visibleLength(rawLine) <= width) {
      out.push(rawLine);
      continue;
    }
    let line = '';
    for (const word of rawLine.split(' ')) {
      const candidate = line ? line + ' ' + word : word;
      if (visibleLength(candidate) > width && line) {
        out.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

module.exports = { theme, colors, visibleLength, truncate, padEnd, padStart, center, wrap, useColor };
