#!/usr/bin/env bash
# ============================================================
#  Reo Code — one-line installer for any VPS
#
#    curl -fsSL https://raw.githubusercontent.com/siddhantpashte123-hub/reo/main/install.sh | bash
#
#  Installs Node.js if missing, installs Reo Code, then launches
#  the setup wizard (provider → API key → model).
# ============================================================
set -euo pipefail

REPO="${REO_REPO:-siddhantpashte123-hub/reo}"
BRANCH="${REO_BRANCH:-main}"
INSTALL_DIR="${REO_INSTALL_DIR:-$HOME/.reo-app}"
BIN_DIR="${REO_BIN_DIR:-/usr/local/bin}"
NODE_MIN=18

# ---- colors (only when tty) --------------------------------
if [ -t 1 ]; then
  B=$'\033[1m'; DIM=$'\033[2m'; R=$'\033[0m'
  PEACH=$'\033[38;5;209m'; GREEN=$'\033[38;5;114m'
  RED=$'\033[38;5;203m'; YEL=$'\033[38;5;221m'; GREY=$'\033[38;5;244m'
else
  B=""; DIM=""; R=""; PEACH=""; GREEN=""; RED=""; YEL=""; GREY=""
fi

say()  { printf "%s\n" "$*"; }
ok()   { printf "  ${GREEN}✔${R} %s\n" "$*"; }
warn() { printf "  ${YEL}▲${R} %s\n" "$*"; }
die()  { printf "  ${RED}✖${R} %s\n" "$*" >&2; exit 1; }
step() { printf "\n${PEACH}${B}▸ %s${R}\n" "$*"; }

banner() {
  printf "\n"
  printf "${PEACH}${B}"
  cat <<'EOF'
   ██████╗ ███████╗ ██████╗
   ██╔══██╗██╔════╝██╔═══██╗
   ██████╔╝█████╗  ██║   ██║
   ██╔══██╗██╔══╝  ██║   ██║
   ██║  ██║███████╗╚██████╔╝
   ╚═╝  ╚═╝╚══════╝ ╚═════╝
EOF
  printf "${R}\n"
  printf "   ${B}Reo Code${R} ${GREY}· your VPS · your key · zero subscription${R}\n\n"
}

need() { command -v "$1" >/dev/null 2>&1; }

SUDO=""
if [ "$(id -u)" -ne 0 ]; then
  if need sudo; then SUDO="sudo"; fi
fi

# ---- node ---------------------------------------------------
install_node() {
  step "Node.js ${NODE_MIN}+ not found — installing"

  if need apt-get; then
    $SUDO apt-get update -qq
    $SUDO apt-get install -y -qq ca-certificates curl gnupg git ripgrep openssh-client >/dev/null 2>&1 || true
    curl -fsSL https://deb.nodesource.com/setup_20.x | $SUDO -E bash - >/dev/null 2>&1
    $SUDO apt-get install -y -qq nodejs >/dev/null 2>&1
  elif need dnf; then
    $SUDO dnf install -y -q nodejs npm git ripgrep openssh-clients >/dev/null 2>&1
  elif need yum; then
    curl -fsSL https://rpm.nodesource.com/setup_20.x | $SUDO -E bash - >/dev/null 2>&1
    $SUDO yum install -y -q nodejs git >/dev/null 2>&1 || true
  elif need apk; then
    $SUDO apk add --no-cache nodejs npm git ripgrep openssh-client >/dev/null 2>&1
  elif need brew; then
    brew install node git ripgrep >/dev/null 2>&1
  fi

  if ! need node; then
    warn "Package manager install failed — trying nvm"
    export NVM_DIR="$HOME/.nvm"
    curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash >/dev/null 2>&1 || true
    # shellcheck disable=SC1091
    [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
    nvm install 20 >/dev/null 2>&1 || true
  fi

  need node || die "Could not install Node.js automatically. Install Node 18+ and re-run."
}

check_node() {
  if ! need node; then install_node; return; fi
  local major
  major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  if [ "$major" -lt "$NODE_MIN" ]; then
    warn "Node $(node -v) is older than ${NODE_MIN}. Upgrading…"
    install_node
  fi
  ok "Node $(node -v)"
}

ensure_tools() {
  local missing=""
  need git || missing="$missing git"
  need ssh || missing="$missing openssh-client"
  if [ -n "$missing" ]; then
    warn "Installing:${missing}"
    if need apt-get; then $SUDO apt-get install -y -qq $missing >/dev/null 2>&1 || true
    elif need dnf; then $SUDO dnf install -y -q $missing >/dev/null 2>&1 || true
    elif need apk; then $SUDO apk add --no-cache $missing >/dev/null 2>&1 || true
    fi
  fi
  need ssh || warn "ssh missing — public tunnels (pinggy) will not work until you install openssh-client"
}

install_reo() {
  step "Installing Reo Code"

  # Prefer the npm package when it exists; otherwise install from source.
  if need npm && npm view reo-code version >/dev/null 2>&1; then
    $SUDO npm install -g reo-code@latest >/dev/null 2>&1 && { ok "Installed from npm"; return; }
  fi

  if [ -d "$INSTALL_DIR/.git" ]; then
    ( cd "$INSTALL_DIR" && git pull --ff-only -q >/dev/null 2>&1 || true )
    ok "Updated $INSTALL_DIR"
  else
    rm -rf "$INSTALL_DIR"
    mkdir -p "$(dirname "$INSTALL_DIR")"
    if ! git clone --depth 1 --branch "$BRANCH" "https://github.com/${REPO}.git" "$INSTALL_DIR" >/dev/null 2>&1; then
      die "git clone failed. Is the repo public? (${REPO})"
    fi
    ok "Cloned into $INSTALL_DIR"
  fi

  chmod +x "$INSTALL_DIR/bin/reo.js" 2>/dev/null || true

  # global `reo` command
  if [ -w "$BIN_DIR" ] || [ -n "$SUDO" ]; then
    $SUDO ln -sf "$INSTALL_DIR/bin/reo.js" "$BIN_DIR/reo" 2>/dev/null || {
      mkdir -p "$HOME/.local/bin"
      ln -sf "$INSTALL_DIR/bin/reo.js" "$HOME/.local/bin/reo"
      warn "Linked to ~/.local/bin — add it to PATH: export PATH=\"\$HOME/.local/bin:\$PATH\""
    }
  else
    mkdir -p "$HOME/.local/bin"
    ln -sf "$INSTALL_DIR/bin/reo.js" "$HOME/.local/bin/reo"
    warn "Linked to ~/.local/bin — add it to PATH: export PATH=\"\$HOME/.local/bin:\$PATH\""
  fi
  ok "Command installed: reo"
}

# ---- main ---------------------------------------------------
banner
say "  ${GREY}repo:${R} $REPO   ${GREY}branch:${R} $BRANCH"
say "  ${GREY}user:${R} $(id -un)  ${GREY}host:${R} $(hostname 2>/dev/null || echo vps)"

step "Checking the machine"
check_node
ensure_tools
ok "git $(git --version 2>/dev/null | awk '{print $3}')"
if need rg; then ok "ripgrep $(rg --version 2>/dev/null | head -1 | awk '{print $2}')"; else warn "ripgrep not found (optional, faster search)"; fi

install_reo

# refresh PATH for this shell
export PATH="$BIN_DIR:$HOME/.local/bin:$PATH"

# `curl … | bash` uses stdin for the script itself, so the wizard needs a real
# terminal. Re-attach /dev/tty when we have one; otherwise just tell the user.
REO_CMD="reo"
if ! need reo; then REO_CMD="node $INSTALL_DIR/bin/reo.js"; fi

if [ "${REO_NO_SETUP:-0}" = "1" ]; then
  step "Skipping setup (REO_NO_SETUP=1)"
elif [ -r /dev/tty ] && [ -w /dev/tty ]; then
  step "Launching setup"
  say "  ${GREY}Pick a provider, paste your key. Nothing is charged by Reo.${R}"
  say ""
  $REO_CMD setup < /dev/tty || true
else
  warn "No terminal available — run setup yourself:"
  say "    ${PEACH}reo setup${R}"
fi

say ""
printf "  ${GREEN}${B}You're all set.${R} Run ${PEACH}${B}reo${R} to start building, or ${PEACH}${B}reo web${R} for the dashboard.\n"
say "  ${GREY}Remote dashboard: ${R}${PEACH}reo web${R}${GREY} then ${R}${PEACH}reo tunnel 4317${R}"
say "  ${GREY}docs: https://github.com/$REPO${R}"
say ""
