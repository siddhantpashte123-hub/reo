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

# ---------------------------------------------------------------------------
# stdin guard
# `curl … | bash` feeds this whole script through stdin. Any inner
# `curl … | bash -` would then steal the remainder of THIS script, which is
# exactly what produces "curl: Failed writing body" and a half-finished node
# install. We re-open the script on fd 9 and exec ourselves with a fresh
# stdin, so every nested pipe behaves normally.
# ---------------------------------------------------------------------------
if [ -z "${REO_STDIN_FIXED:-}" ] && [ ! -t 0 ]; then
  export REO_STDIN_FIXED=1
  self="${BASH_SOURCE[0]:-}"
  if [ "$self" = "-" ] || [ ! -f "$self" ]; then self=""; fi
  if [ -n "$self" ]; then
    exec 9<"$self"
  else
    exec 9<&0
  fi
  exec bash /dev/fd/9 "$@"
fi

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

# ---------------------------------------------------------------------------
# sudo may have no terminal (or no tty at all). Find one, or fall back to
# /dev/null so commands never block on a password prompt.
# ---------------------------------------------------------------------------
REO_TTY=""
for _cand in /dev/tty /proc/self/fd/0 /proc/$$/fd/0; do
  if [ -r "$_cand" ]; then
    if [ "$_cand" = "/dev/tty" ] && ! ( : < /dev/tty ) 2>/dev/null; then continue; fi
    REO_TTY="$_cand"; break
  fi
done
export SUDO_PROMPT="[sudo] password for Reo install: "
REO_ASKPASS_NOTE=""
# run sudo without ever hanging on a hidden password prompt
sudo_nb() { if [ -n "$REO_TTY" ]; then $SUDO "$@" < "$REO_TTY"; else $SUDO -n "$@" < /dev/null; fi; }

# ---- node ---------------------------------------------------
# fetch a downloaded helper script safely (never pipe into a shell)
run_remote_script() {
  local url="$1"; shift
  local tmp
  tmp="$(mktemp /tmp/reo-helper.XXXXXX.sh)"
  if curl -fsSL --retry 4 --retry-delay 2 --retry-connrefused --connect-timeout 20 --http1.1 "$url" -o "$tmp" 2>/dev/null && [ -s "$tmp" ]; then
    "$@" "$tmp" >/dev/null 2>&1 || true
    rm -f "$tmp"
    return 0
  fi
  rm -f "$tmp"
  return 1
}

# download a Node build straight from nodejs.org (works on any distro)
install_node_tarball() {
  local arch; arch="$(uname -m)"
  case "$arch" in
    x86_64|amd64) arch="x64" ;;
    aarch64|arm64) arch="arm64" ;;
    armv7l) arch="armv7l" ;;
    *) return 1 ;;
  esac
  local ver="20.18.1"
  local name="node-v${ver}-linux-${arch}"
  local url="https://nodejs.org/dist/v${ver}/${name}.tar.xz"
  local tmp; tmp="$(mktemp -d /tmp/reo-node.XXXXXX)"

  say "    downloading ${GREY}${url}${R}"
  CURL_NET=(--retry 4 --retry-delay 2 --retry-connrefused --connect-timeout 20
            --speed-time 90 --speed-limit 512 -sS)
  if ! curl -fsSL "${CURL_NET[@]}" --http1.1 --tlsv1.2 "$url" -o "$tmp/node.tar.xz" 2>/dev/null; then
    # second attempt: no TLS pinning at all (some old curl builds choke on --tlsv1.2)
    if ! curl -fsSL "${CURL_NET[@]}" "$url" -o "$tmp/node.tar.xz" 2>/dev/null; then
      warn "download failed — network/proxy issue. Retry the installer; it resumes cleanly."
      rm -rf "$tmp"; return 1
    fi
  fi
  if ! tar -xJf "$tmp/node.tar.xz" -C "$tmp" 2>/dev/null; then
    # xz missing (minimal images) — try gzip build
    if curl -fsSL --retry 3 "$url.gz" -o "$tmp/node.tar.gz" 2>/dev/null; then
      tar -xzf "$tmp/node.tar.gz" -C "$tmp" || { rm -rf "$tmp"; return 1; }
    else
      rm -rf "$tmp"; return 1
    fi
  fi
  local src="$tmp/${name}"
  if [ ! -x "$src/bin/node" ]; then
    warn "downloaded archive was incomplete — retrying with resume"
    if curl -fL --retry 4 --retry-delay 2 -C - "$url" -o "$tmp/node.tar.xz" 2>/dev/null; then
      rm -rf "$tmp/${name}"
      tar -xJf "$tmp/node.tar.xz" -C "$tmp" 2>/dev/null || true
    fi
  fi
  [ -x "$tmp/${name}/bin/node" ] || { rm -rf "$tmp"; return 1; }
  src="$tmp/${name}"

  sudo_nb mkdir -p /usr/local/lib/nodejs
  sudo_nb rm -rf "/usr/local/lib/nodejs/${name}"
  sudo_nb mv "$src" /usr/local/lib/nodejs/
  sudo_nb ln -sf "/usr/local/lib/nodejs/${name}/bin/node" /usr/local/bin/node
  sudo_nb ln -sf "/usr/local/lib/nodejs/${name}/bin/npm" /usr/local/bin/npm
  sudo_nb ln -sf "/usr/local/lib/nodejs/${name}/bin/npx" /usr/local/bin/npx
  rm -rf "$tmp"
  hash -r 2>/dev/null || true
  need node
}

install_node() {
  step "Node.js ${NODE_MIN}+ not found — installing"

  if need apt-get; then
    sudo_nb apt-get update -qq >/dev/null 2>&1 || warn "apt update failed (repository unreachable)"
    sudo_nb apt-get install -y -qq ca-certificates curl gnupg git ripgrep openssh-client >/dev/null 2>&1 || true
  elif need dnf; then
    sudo_nb dnf install -y -q ca-certificates curl git ripgrep openssh-clients >/dev/null 2>&1 || true
  elif need apk; then
    sudo_nb apk add --no-cache ca-certificates curl bash tar xz git ripgrep openssh-client >/dev/null 2>&1 || true
  fi

  # 1) distro package (fast, good enough on modern images)
  if ! need node; then
    say "    trying distro package"
    if need apt-get; then sudo_nb apt-get install -y -qq nodejs npm >/dev/null 2>&1 || true
    elif need dnf; then sudo_nb dnf install -y -q nodejs npm >/dev/null 2>&1 || true
    elif need yum; then sudo_nb yum install -y -q nodejs npm >/dev/null 2>&1 || true
    elif need apk; then sudo_nb apk add --no-cache nodejs npm >/dev/null 2>&1 || true
    elif need brew; then brew install node >/dev/null 2>&1 || true
    fi
    hash -r 2>/dev/null || true
  fi

  # 2) NodeSource repo — downloaded to a file, never piped into a shell
  if ! need node; then
    say "    trying NodeSource repo"
    if need apt-get; then
      run_remote_script https://deb.nodesource.com/setup_20.x $SUDO bash
      sudo_nb apt-get install -y -qq nodejs >/dev/null 2>&1 || true
    elif need dnf || need yum; then
      run_remote_script https://rpm.nodesource.com/setup_20.x $SUDO bash
      sudo_nb dnf install -y -q nodejs >/dev/null 2>&1 || sudo_nb yum install -y -q nodejs >/dev/null 2>&1 || true
    fi
    hash -r 2>/dev/null || true
  fi

  # 3) official tarball from nodejs.org — distro independent
  if ! need node; then
    say "    trying official nodejs.org tarball"
    install_node_tarball || true
  fi

  # 4) nvm, as a last resort for non-root installs
  if ! need node; then
    say "    trying nvm"
    export NVM_DIR="$HOME/.nvm"
    run_remote_script https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh bash || true
    # shellcheck disable=SC1091
    [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
    if command -v nvm >/dev/null 2>&1; then nvm install 20 >/dev/null 2>&1 || true; fi
    command -v node >/dev/null 2>&1 && export PATH="$(dirname "$(command -v node)"):$PATH"
  fi

  if ! need node; then
    die "Could not install Node.js automatically. Install Node 18+ manually:
     curl -fsSL https://nodejs.org/dist/v20.18.1/node-v20.18.1-linux-x64.tar.xz -o /tmp/node.tar.xz
     sudo tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1
  then re-run the installer."
  fi
}

check_node() {
  if ! need node; then install_node; return; fi
  local major
  major="$(node -v 2>/dev/null | sed 's/^v//' | cut -d. -f1)"
  case "$major" in ''|*[!0-9]*) major=0 ;; esac
  if [ "$major" -lt "$NODE_MIN" ]; then
    warn "Node $(node -v) is older than ${NODE_MIN}. Upgrading…"
    # apt's own nodejs is often too old; force the tarball route
    if ! install_node_tarball; then install_node; fi
    major="$(node -v 2>/dev/null | sed 's/^v//' | cut -d. -f1)"
    case "$major" in ''|*[!0-9]*) major=0 ;; esac
    if [ "$major" -lt "$NODE_MIN" ]; then
      die "Node $(node -v 2>/dev/null || echo '?') is too old and the upgrade failed (network?).
  Install Node 20 manually, then re-run:
     curl -fsSL https://nodejs.org/dist/v20.18.1/node-v20.18.1-linux-x64.tar.xz -o /tmp/node.tar.xz
     sudo tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1"
    fi
  fi
  ok "Node $(node -v)"
}

ensure_tools() {
  local missing=""
  need git || missing="$missing git"
  need ssh || missing="$missing openssh-client"
  if [ -n "$missing" ]; then
    warn "Installing:${missing}"
    if need apt-get; then sudo_nb apt-get install -y -qq $missing >/dev/null 2>&1 || true
    elif need dnf; then sudo_nb dnf install -y -q $missing >/dev/null 2>&1 || true
    elif need apk; then sudo_nb apk add --no-cache $missing >/dev/null 2>&1 || true
    fi
  fi
  need ssh || warn "ssh missing — public tunnels (pinggy) will not work until you install openssh-client"
}

install_reo() {
  step "Installing Reo Code"

  # Prefer the npm package when it exists; otherwise install from source.
  if need npm && npm view reo-code version >/dev/null 2>&1; then
    sudo_nb npm install -g reo-code@latest >/dev/null 2>&1 && { ok "Installed from npm"; return; }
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
    sudo_nb ln -sf "$INSTALL_DIR/bin/reo.js" "$BIN_DIR/reo" 2>/dev/null || {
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
REO_CLI="reo"
if ! need reo; then REO_CLI="node $INSTALL_DIR/bin/reo.js"; fi

if [ "${REO_NO_SETUP:-0}" = "1" ]; then
  step "Skipping setup (REO_NO_SETUP=1)"
elif [ -r /dev/tty ] && [ -w /dev/tty ]; then
  step "Launching setup"
  say "  ${GREY}Pick a provider, paste your key. Nothing is charged by Reo.${R}"
  say ""
  $REO_CLI setup < /dev/tty || warn "Setup cancelled — run 'reo connect' any time."
else
  warn "No terminal available — run setup yourself:"
  say "    ${PEACH}reo${R}                      ${DIM}start the agent${R}"
  say "    ${PEACH}reo connect${R}              ${DIM}swap the key later — one paste${R}"
fi

say ""
printf "  ${GREEN}${B}You're all set.${R} Run ${PEACH}${B}reo${R} to start building, or ${PEACH}${B}reo web${R} for the dashboard.\n"
say "  ${GREY}Remote dashboard: ${R}${PEACH}reo web${R}${GREY} then ${R}${PEACH}reo tunnel 4317${R}"
say "  ${GREY}docs: https://github.com/$REPO${R}"
say ""
