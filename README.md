# ✻ Reo Code

**The Claude Code experience, without a subscription.** A self-hosted AI coding agent for
your own VPS — bring your own API key (Google Gemini or Groq free tier, OpenRouter, or any
OpenAI-compatible endpoint) and get full control of the machine: files, shell, servers and
public links.

```
  ██████╗ ███████╗ ██████╗
  ██╔══██╗██╔════╝██╔═══██╗
  ██████╔╝█████╗  ██║   ██║      your VPS · your key · zero subscription
  ██╔══██╗██╔══╝  ██║   ██║
  ██║  ██║███████╗╚██████╔╝
  ╚═╝  ╚═╝╚══════╝ ╚═════╝
```

---

## Quick start (one command) ⚡

```bash
curl -fsSL -o /tmp/reo-one.sh https://raw.githubusercontent.com/siddhantpashte123-hub/reo/main/one.sh \
  && bash /tmp/reo-one.sh YOUR_API_KEY
```

What it does: detects the provider from the key → sets IPv4-first DNS → installs Reo (if
missing) → verifies the model and saves the config → launches the agent.

Run a task right away:

```bash
bash /tmp/reo-one.sh YOUR_API_KEY "build a tic-tac-toe game and host it on port 1212"
```

---

## 1. Install

On your VPS, over SSH:

```bash
curl -fsSL https://raw.githubusercontent.com/siddhantpashte123-hub/reo/main/install.sh | bash
```

The installer:

- installs Node.js 18+ (if missing), `git`, `ssh` and `ripgrep`
- clones Reo Code into `~/.reo-app` and puts `reo` on your `PATH`
- starts the setup wizard:

```
1. Choose a provider →  1) Google Gemini (free, recommended)   2) Groq   3) OpenRouter   4) OpenAI   5) Other
2. Paste your API key (Gemini: aistudio.google.com/api-keys — no card needed)
3. Pick a model
4. Connection verified → done ✔
```

Nothing is charged by Reo — the key and the provider are yours.

**Manual install (no installer):**

```bash
git clone https://github.com/siddhantpashte123-hub/reo.git
cd reo && npm link            # provides the `reo` command
reo connect                   # fastest: paste a key, everything else is automatic
reo setup                     # wizard, if you want to choose the provider yourself
```

---

## 2. Usage

```bash
reo                                  # interactive agent (REPL)
reo "build a tic-tac-toe game and run it on port 3000"   # one-shot
reo web                              # web dashboard (default :4317)
reo web --port 8080 --host 0.0.0.0
reo connect [key]                    # paste a key — provider + model set themselves
reo tunnel 3000                      # public pinggy link for any port
reo doctor                           # machine + provider health check
reo status                           # show current config
reo models                           # list model ids your key can actually use
reo heal                             # auto-pick a model that still works (fixes 404s)
reo model <id>                       # switch model
reo setup --reset                    # redo provider/key setup
```

### Inside the REPL

| command | what it does |
|---|---|
| `/setup` | change provider / key / model |
| `/model <id>` | switch model |
| `/models` | live model list from the provider API |
| `/heal` | fix 404s: auto-select a working model |
| `/status` | config, key, token usage |
| `/ps`, `/logs <id>`, `/kill <id>` | background servers |
| `/link <port>` | public pinggy link |
| `/port` | listening ports |
| `/todos` | current task plan |
| `/approve` | switch between ask and auto approval |
| `/web` | start the dashboard |
| `/clear`, `/exit` | new session, quit |

---

## 3. What it can do

| Tool | Purpose |
|---|---|
| `read_file` / `write_file` / `edit_file` | read, write and edit any file on the machine |
| `list_files` / `search` | explore a repo, ripgrep search |
| `shell` | any bash command (apt, git, systemctl, curl…) |
| `start_server` / `get_logs` / `stop_process` | run background dev servers and read their logs |
| `share_port` / `stop_tunnel` | public HTTPS link through **pinggy.io** |
| `http_request` | test your own server/API |
| `todo_write` | track a multi-step plan |
| `ask_user` | ask you when a decision is blocking |
| **auto-heal** | if a model is retired (404), Reo finds a working one, switches and saves it |

Example flow — *"build a tic-tac-toe game"*:

1. The agent writes a plan (`todo_write`)
2. It writes the files (`write_file`)
3. It starts the server (`start_server` → port 3000)
4. It checks the logs and tests with curl
5. When you say **"give me the link"** → `share_port` → `https://xxxx.pinggy.link` 💫

### Approval (safety)

Destructive commands (`rm -rf /`, `mkfs`, `dd of=/dev/sd*`, fork bombs, shutdown…) always ask
for confirmation — in the terminal or with one click in the dashboard. `reo --yes` or
`/approve` enables auto mode.

---

## 4. Web dashboard

```bash
reo web
```

- Warm charcoal + peach theme, mobile friendly
- Streaming chat, live tool cards, inline approvals, public-link cards
- Session history, running servers with logs, and a "Share" button for every listening port
- Token protected (the printed link includes `?token=`)

On a remote VPS: `reo web --port 4317`, then `reo tunnel 4317` for a secure HTTPS URL.

---

## 5. Providers

| Provider | Base URL | Free tier | Notes |
|---|---|---|---|
| **Google Gemini** | `https://generativelanguage.googleapis.com/v1beta/openai` | ✅ **1,500 req/day** | best free option for an agent · 1M context · **no card** |
| **Groq** | `https://api.groq.com/openai/v1` | ✅ | fastest, but the free plan allows only 8K tokens/min (429s quickly) |
| **OpenRouter** | `https://openrouter.ai/api/v1` | ✅ (`:free` models) | 300+ models behind one key |
| **OpenAI** | `https://api.openai.com/v1` | ❌ | official |
| **Other / self-hosted** | e.g. `http://localhost:11434/v1` | ✅ | Ollama, vLLM, Together, DeepSeek… |

Keys live in `~/.reo/.env` with `chmod 600`. Nothing goes to any cloud except the provider
you picked.

---

## 6. Configuration

```
~/.reo/
├── config.json     # provider, model, approve mode, web port
├── .env            # API keys (600)
├── sessions/       # one JSON per chat
└── logs/
```

You can also supply keys through the environment:

```bash
export GEMINI_API_KEY=AQ...
export GROQ_API_KEY=gsk_...
export OPENROUTER_API_KEY=sk-or-...
```

---

## 7. Requirements

- A Linux VPS (Ubuntu/Debian/Fedora/Alpine) or macOS — anything with Node
- Node.js **18+** (the installer handles it)
- An `ssh` client for pinggy tunnels (`openssh-client`)
- Outbound internet

---

## 8. FAQ

**Is Reo free?** Reo itself is free and open source. You only pay your provider — and with
the Gemini or Groq free tier that is ₹0.

**Where does my data go?** Files and commands stay on your VPS. Only the chat goes to the
provider you chose.

**How long does a pinggy link last?** A free tunnel lasts about 60 minutes. If it closes,
run `/link <port>` again.

**Does the model need tool-calling support?** Yes — the agent depends on tools. Gemini
Flash/Pro, Groq's GPT-OSS / Llama 3.3 70B and OpenRouter's free Qwen3-Coder / DeepSeek all work.

**Windows?** Use WSL2 (`install.sh` works there too).

---

## 9. Development

```bash
node bin/reo.js            # REPL
node bin/reo.js web        # dashboard
npm test                   # node:test suite
```

Structure:

```
bin/reo.js       CLI entry
src/connect.js   one-step connect (detect provider + verify model)
src/setup.js     wizard
src/agent.js     tool-calling loop, provider fallback
src/llm.js       OpenAI-compatible streaming client, timeouts, retries
src/models.js    model-id hygiene
src/tools.js     file/shell/server/tunnel tools
src/repl.js      terminal UI
src/web.js + src/web/   dashboard (server + UI)
install.sh       one-line VPS installer
one.sh           all-in-one install + connect + run
```

MIT © Reo Code — built for one VPS, one key, and zero subscription.

---

## 10. Troubleshooting: install

### `curl: Failed writing body` right after "Node.js 18+ not found"

The old installer launched the NodeSource script through `curl … | bash -`; a pipe inside a
pipe truncated the script. **This is fixed** (the installer detaches stdin and writes every
downloaded helper to a file before running it). If an old version is still cached:

```bash
curl -fsSL -o /tmp/reo.sh https://raw.githubusercontent.com/siddhantpashte123-hub/reo/main/install.sh && bash /tmp/reo.sh
```

### Node.js will not install (network/proxy)

```bash
# Node 20 manually, then re-run the installer
curl -fsSL https://nodejs.org/dist/v20.18.1/node-v20.18.1-linux-x64.tar.xz -o /tmp/node.tar.xz
sudo tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1
node -v   # v20.18.1
```

### Non-root user

The installer uses `sudo`, which needs a terminal for the password prompt. Without sudo:

```bash
REO_INSTALL_DIR=$HOME/.reo-app REO_BIN_DIR=$HOME/.local/bin \
  bash <(curl -fsSL https://raw.githubusercontent.com/siddhantpashte123-hub/reo/main/install.sh)
export PATH="$HOME/.local/bin:$PATH"
```

### Outbound blocked on Azure/AWS/GCP

Ports **443 and 80** must be open outbound (`raw.githubusercontent.com`,
`deb.nodesource.com`, `nodejs.org`, `api.groq.com`). Behind a corporate proxy:

```bash
export https_proxy=http://proxy:3128 http_proxy=http://proxy:3128
```

---

## 11. "Model not available (HTTP 404)"

Providers retire model ids all the time (Groq dropped its old Llama ids). Reo now handles it:

1. **Automatic** — on a 404, Reo picks a working id from the live `/models` list, switches,
   saves it and answers the turn:
   ```
   ▲ Model "llama-3.3-70b-versatile" is gone — finding one that works…
   ✔ Switched to "openai/gpt-oss-120b" and saved it for next time.
   ```
2. **Manual** — see what your key can use:
   ```bash
   reo models          # full list, current model marked ●
   reo model <id>      # choose one
   reo heal            # or let Reo find one
   reo doctor          # is the provider OK?
   ```
3. **Read the error** — Reo now shows the provider's own words (*"provider said: The model …
   does not exist"*), so you can tell:
   - *model … does not exist* → change the model (`reo models`)
   - *404 Not Found / html* → wrong base URL (must end in `/v1`)
   - *401/403* → wrong API key → `reo setup --reset`
   - *ECONNREFUSED / fetch failed* → network/proxy → `curl -sI <baseUrl>/models`

---

## 12. Rate limits (HTTP 429)

Free tiers have hard limits (Groq free: **30 req/min, 8,000 tokens/min, 200,000 tokens/day** —
a single agent turn can exhaust that).

**Reo waits by itself.** On a 429 it reads the provider's `retry-after`, shows a countdown and
**continues the same turn**:

```
▲ Rate limited — retrying in 6s (attempt 1/3 · rate_limit)
```

Waits are capped at 15 seconds so a turn never freezes.

**If another provider key is saved, Reo switches instead of waiting:**

```
↻ Out of quota on Google Gemini — switching to Groq (openai/gpt-oss-120b)
a saved key on another provider took over — the task keeps going
```

**Fastest fix when you are stuck — change provider:**

```bash
reo connect            # paste a Gemini key → 1,500 req/day, no card
reo doctor             # → Provider OK
```

Or use a smaller model / smaller tasks:

```bash
reo model openai/gpt-oss-20b      # fewer tokens = less throttling
```

To stay on Groq: add a card to your Groq account (limits go up ~10×), or lower `maxTokens` in
`~/.reo/config.json` (4096 → 2048).

---

## 13. Gemini specifics

| Symptom | Cause | What Reo does now |
|---|---|---|
| `This model models/gemini-2.5-flash is no longer available to new users` | Gemini's `/models` returns ids prefixed with `models/`, but the chat payload rejects that prefix | normalises ids (`models/x` → `x`) everywhere |
| `gemini-2.5-flash` returns 404 | pinned ids are retired for new projects | defaults to the **`gemini-flash-latest`** alias, which survives retirement |
| Auto-heal also returned 404 | it reused ids the provider listed that cannot answer chat | heal now **verifies every candidate with a real chat call** and skips image/tts/embedding ids |
| Key warning for a valid key | new Gemini keys look like `AQ.Ab8RN6…` (older ones start with `AIza…`) | the prefix check is disabled for Gemini |
| The masked key prompt repeated its line | the prompt was reprinted on every keystroke | single-line redraw |

Manual fix if you ever get stuck:

```bash
reo models                 # bare ids (models/ prefix stripped)
reo model gemini-flash-latest
reo heal                   # verifies, then sets it
```

---

## 14. Timeouts ("verify connection" never finishes)

There used to be no timeouts, so a silent provider left the spinner running forever. Every
call is bounded now:

| Call | Default | Override |
|---|---|---|
| `/models` listing | 15s | `REO_TIMEOUT_MODELS` |
| verify / ping | 20s | `REO_TIMEOUT_PING` |
| first byte of a reply | 30s | `REO_TIMEOUT_REQUEST` |
| silence mid-stream | 40s | `REO_TIMEOUT_IDLE` |
| `http_request` tool | 20s | `REO_TIMEOUT_HTTP` |
| dashboard API calls | 120s | — |

Behaviour:

- **503 / 5xx** → setup retries twice (2s, 4s) before reporting an error
- **timeout** → one retry, then `did not respond within 20s` + "Nothing was saved"
- **stream stalls mid-reply** → `Reply stalled — no data for 40s` (a half-seen reply is never re-sent)
- retries are visible: `▲ No answer yet — retrying in 2s (attempt 1/3 · timeout)`

Quick check:

```bash
reo doctor                     # should print ✔ Provider OK
curl -sS -m 10 -o /dev/null -w "%{http_code}\n" \
  https://generativelanguage.googleapis.com/v1beta/openai/models \
  -H "Authorization: Bearer $GEMINI_API_KEY"
```

---

## 15. `reo connect` — paste a key, everything else is automatic

```bash
reo connect              # asks only for the key (masked, single line)
reo connect AQ.Ab8RN6…   # or pass it directly
```

Under the hood:

1. **The provider is recognised from the key's shape** — `AQ.`/`AIza` → Gemini, `gsk_` → Groq,
   `sk-or-` → OpenRouter, `sk-` → OpenAI
2. An unknown shape is **probed against every provider** (whichever `/models` accepts the key)
3. The model is **verified with a real chat call** — a retired id is never saved
4. Key + config saved → `✔ Connected · model ✓ verified`

```
│ Connected  ·  zero questions, ready to build
│ provider   Google Gemini  (detected from key)
│ model      gemini-flash-latest ✓ verified
│ models     3 on your key · answered in 31ms
```

When you change provider, `reo connect` writes a **clean config** (keeping your name, agent
and web settings) so a stale model or base URL can never survive a reconnect.

---

## 16. `HTTP 401 Missing Authentication header`

This means **no key was found**. The usual cause: the config names one provider (`openrouter`)
while the model belongs to another (`gemini-flash-latest`), and the named provider has no key
in `.env`. Older builds sent the request anyway, so the provider answered 401.

Reo now stops before the request:

```
✖ Config points at openrouter, but no API key is saved for it.
  That is why the provider answers HTTP 401 (missing authentication header).
  Fix in one step: reo connect   ·   paste a key, provider + model re-sync automatically
```

And it refuses cross-provider models:

```
✖ Model "gemini-flash-latest" belongs to Google Gemini, but your provider is OpenRouter.
  Fix it with one command: reo connect
```

**Immediate fix:**

```bash
reo connect                 # paste a key, everything re-syncs
```
