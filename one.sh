#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  Reo Code — all-in-one
#  Install + connect + run, in one command.
#
#  Usage
#    bash reo-one.sh <KEY>                  # set up, then open the agent
#    bash reo-one.sh <KEY> "make a tic tac toe game on port 1212"
#    KEY=AQ.Ab8… bash reo-one.sh            # key from the environment
#
#  Optional env
#    REO_MODEL=gemini-flash-lite-latest     # force a model
#    REO_PROVIDER=gemini                    # force a provider
#    REO_FORCE_INSTALL=1                    # reinstall even if reo exists
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

REPO="${REO_REPO:-siddhantpashte123-hub/reo}"
BRANCH="${REO_BRANCH:-main}"
KEY="${1:-${KEY:-}}"
if [ -n "${1:-}" ]; then shift; fi
TASK="${*:-}"

if [ -t 1 ]; then
  B=$'\033[1m'; D=$'\033[2m'; P=$'\033[38;5;209m'; G=$'\033[32m'; Y=$'\033[33m'; X=$'\033[31m'; R=$'\033[0m'
else B=''; D=''; P=''; G=''; Y=''; X=''; R=''; fi
say()  { printf '%s\n' "$*"; }
step() { printf '\n%s▸ %s%s\n' "$P$B" "$*" "$R"; }
ok()   { printf '  %s✔%s %s\n' "$G" "$R" "$*"; }
warn() { printf '  %s!%s %s\n' "$Y" "$R" "$*"; }
die()  { printf '  %s✖%s %s\n' "$X" "$R" "$*" >&2; exit 1; }

say ""
say "  ${P}${B}Reo Code${R} ${D}· all-in-one: install → connect → build${R}"
say ""

# ── 1. the key ───────────────────────────────────────────────────────────────
if [ -z "$KEY" ] && [ -r /dev/tty ]; then
  printf '  Paste your API key (hidden): '
  stty -echo < /dev/tty 2>/dev/null || true
  read -r KEY < /dev/tty
  stty echo < /dev/tty 2>/dev/null || true
  say ""
fi
KEY="$(printf '%s' "$KEY" | tr -d '[:space:]')"
[ -n "$KEY" ] || die "No API key. Free Gemini key: https://aistudio.google.com/api-keys"

# ── 2. provider + a model that is safe to use ───────────────────────────────
# Guard models (groq's *-safeguard-* / 20b) have tiny TPM budgets and answer
# normal agent prompts with HTTP 413, so never default to them.
case "$KEY" in
  gsk_*)      PROVIDER="${REO_PROVIDER:-groq}";       MODEL="${REO_MODEL:-openai/gpt-oss-120b}" ;;
  sk-or-*)    PROVIDER="${REO_PROVIDER:-openrouter}"; MODEL="${REO_MODEL:-}" ;;
  AQ.*|AIza*) PROVIDER="${REO_PROVIDER:-gemini}";     MODEL="${REO_MODEL:-gemini-flash-latest}" ;;
  sk-*)       PROVIDER="${REO_PROVIDER:-openai}";     MODEL="${REO_MODEL:-}" ;;
  *)          PROVIDER="${REO_PROVIDER:-}";           MODEL="${REO_MODEL:-}" ;;
esac
ok "key detected: ${PROVIDER:-unknown}${MODEL:+ · $MODEL}"
[ "$PROVIDER" = "groq" ] && warn "Groq free = 8k tokens/min · bade tasks ke liye Gemini free tier better hai"

# broken IPv6 on VPSes is the usual cause of "no answer"/timeouts
export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--dns-result-order=ipv4first"

# ── 3. install (only when missing) ──────────────────────────────────────────
have_reo() { command -v reo >/dev/null 2>&1; }
if [ "${REO_FORCE_INSTALL:-0}" = "1" ] || ! have_reo; then
  step "Installing Reo Code"
  curl -fsSL -m 60 -o /tmp/reo-install.sh "https://raw.githubusercontent.com/$REPO/$BRANCH/install.sh" \
    || die "could not download the installer (github.com blocked?)"
  REO_NO_SETUP=1 bash /tmp/reo-install.sh || die "install failed — see messages above"
  export PATH="/usr/local/bin:$HOME/.local/bin:$PATH"
  have_reo || die "installed, but 'reo' is not on PATH — open a new shell and rerun"
fi
ok "reo ready: $(reo --version 2>/dev/null || echo present)"

# ── 4. connect (provider + model auto-detected, model verified) ─────────────
step "Connecting"
set -- "$KEY"
[ -n "$MODEL" ] && set -- "$KEY" --model "$MODEL"
[ -n "$PROVIDER" ] && set -- "$@" --provider "$PROVIDER"
reo connect "$@" | sed 's/^/  /' || die "connect failed — see messages above"
ok "connected"

# ── 5. first task, or hand over to the agent ────────────────────────────────
if [ -n "$TASK" ]; then
  step "Running: $TASK"
  exec reo ask "$TASK"
fi

say ""
say "  ${G}${B}Ready.${R} ${D}next:${R} ${P}reo${R} ${D}(agent) · ${R}${P}reo web${R} ${D}(dashboard) · ${R}${P}reo doctor${R} ${D}(checks)${R}"
say ""
if [ -t 0 ] && [ -t 1 ]; then exec reo; fi
say "  non-interactive shell — start it with: ${P}reo${R}"
