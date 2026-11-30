# ✻ Reo Code

**Claude Code ka feel, bina subscription ke.** Apne VPS pe chalne wala AI coding agent —
apni API key (Groq free tier / OpenRouter / kuch bhi OpenAI-compatible) laao, aur poori
machine tumhare haath mein: files, shell, servers, aur public links.

```
  ██████╗ ███████╗ ██████╗
  ██╔══██╗██╔════╝██╔═══██╗
  ██████╔╝█████╗  ██║   ██║      your VPS · your key · zero subscription
  ██╔══██╗██╔══╝  ██║   ██║
  ██║  ██║███████╗╚██████╔╝
  ╚═╝  ╚═╝╚══════╝ ╚═════╝
```

---

## 0. All-in-one (ek hi command) ⚡

```bash
curl -fsSL -o /tmp/reo-one.sh https://raw.githubusercontent.com/siddhantpashte123-hub/reo/main/one.sh \
  && bash /tmp/reo-one.sh AQ.tumhari_key
```

Karta hai: key se provider pehchanta → IPv4-first set → reo install (agar nahi hai) →
model verify karke connect → agent chalu.

Task bhi saath:

```bash
bash /tmp/reo-one.sh AQ.tumhari_key "tic tac toe game banao aur port 1212 pe host karo"
```

---

## 1. Install (ek command)

VPS pe SSH karo, phir:

```bash
curl -fsSL https://raw.githubusercontent.com/siddhantpashte123-hub/reo/main/install.sh | bash
```

Installer khud hi:
- Node.js 18+ (missing ho to), `git`, `ssh`, `ripgrep` install karta hai
- Reo Code ko `~/.reo-app` mein daalta hai aur `reo` command global banata hai
- Setup wizard chalu karta hai:

```
1. Provider chuno  →  1) Groq   2) Google Gemini (free, recommended)   3) OpenRouter   4) OpenAI   5) Other
2. API key paste karo (Groq free tier: console.groq.com/keys)
3. Model chuno
4. Connection verify → done ✔
```

Kuch bhi tumhari taraf se charge nahi hota — key tumhari, provider tumhara.

**Bina installer ke (manual):**

```bash
git clone https://github.com/siddhantpashte123-hub/reo.git
cd reo && npm link            # `reo` command
reo connect                   # ⚡ fastest: sirf key paste karo, baaki sab khud
reo setup                     # wizard (provider khud choose karna ho to)
```

---

## 2. Use karna

```bash
reo                                  # interactive agent (REPL)
reo "tic tac toe game banao aur port 3000 pe chalao"   # one-shot
reo web                             # premium web dashboard (default :4317)
reo web --port 8080 --host 0.0.0.0
reo tunnel 3000                     # kisi bhi port ka public pinggy link
reo doctor                          # machine + provider health check
reo status                          # config dekho
reo models                          # list model ids your API key can actually use
reo heal                            # auto-pick a model that still works (fixes 404s)
reo model <id>                      # model switch
reo setup --reset                   # provider/key dobara set karo
```

### REPL ke andar
| command | kaam |
|---|---|
| `/setup` | provider / key / model badlo |
| `/model <id>` | model switch |
| `/models` | live model list (provider API se) |
| `/heal` | 404 fix: working model auto-select |
| `/status` | config, key, tokens |
| `/ps`, `/logs <id>`, `/kill <id>` | background servers |
| `/link <port>` | pinggy public link |
| `/port` | listening ports |
| `/todos` | current task plan |
| `/approve` | ask ↔ auto approval mode |
| `/web` | dashboard start karo |
| `/clear`, `/exit` | naya session, quit |

---

## 3. Ye kya kya kar sakta hai

| Tool | Kaam |
|---|---|
| `read_file` / `write_file` / `edit_file` | poori machine ki files padhna, likhna, edit karna |
| `list_files` / `search` | repo explore, ripgrep search |
| `shell` | koi bhi bash command (apt, git, systemctl, curl…) |
| `start_server` / `get_logs` / `stop_process` | dev servers background mein chalana + logs |
| `share_port` / `stop_tunnel` | **pinggy.io** se public https link |
| `http_request` | apne hi server/API test karna |
| `todo_write` | multi-step plan track karna |
| `ask_user` | jab decision block kar raha ho |
| **auto-heal** | model retire ho jaye (404) → Reo khud working model dhoondh ke switch + save karta hai |

Example flow — *"tic tac toe game banao"*:

1. Agent plan banata hai (`todo_write`)
2. Files likhta hai (`write_file`)
3. Server start karta hai (`start_server` → port 3000)
4. Logs check karta hai, curl se test karta hai
5. Jab tum bolo **"link do"** → `share_port` → `https://xxxx.pinggy.link` 💫

### Approval (safety)
Destructive commands (`rm -rf /`, `mkfs`, `dd of=/dev/sd*`, fork bomb, shutdown…)
automatically confirm maangte hain — terminal mein ya dashboard mein ek click se.
`reo --yes`, `/approve` se auto mode on ho sakta hai.

---

## 4. Web dashboard

```bash
reo web
```

- Warm charcoal + peach theme, mobile-friendly
- Streaming chat, live tool cards, inline approvals, public-link cards
- Sessions history, running servers + logs, listening ports ka "Share" button
- Token-protected (link mein `?token=` hota hai)

Remote VPS pe kholein: `reo web --port 4317` phir `reo tunnel 4317` → secure https URL.

---

## 5. Providers

| Provider | Base URL | Free tier | Notes |
|---|---|---|---|
| **Google Gemini** | `https://generativelanguage.googleapis.com/v1beta/openai` | ✅ **1,500 req/day** | agent ke liye best free option · 1M context · **no card** |
| **Groq** | `https://api.groq.com/openai/v1` | ✅ | sabse fast, par free me 8K tokens/min (jaldi 429) |
| **OpenRouter** | `https://openrouter.ai/api/v1` | ✅ (`:free` models) | 300+ models, ek key |
| **OpenAI** | `https://api.openai.com/v1` | ❌ | official |
| **Other / self-hosted** | e.g. `http://localhost:11434/v1` | ✅ | Ollama, vLLM, Together, DeepSeek… |

Keys `~/.reo/.env` mein `chmod 600` ke saath rehti hain. Kuch bhi cloud pe nahi jaata
siwaay tumhare chune hue provider ke.

---

## 6. Config

```
~/.reo/
├── config.json     # provider, model, approve mode, web port
├── .env            # API keys (600)
├── sessions/       # har chat ka JSON
└── logs/
```

Apna provider env se bhi de sakte ho:

```bash
export GROQ_API_KEY=gsk_...
export OPENROUTER_API_KEY=sk-or-...
```

---

## 7. Requirements

- Linux VPS (Ubuntu/Debian/Fedora/Alpine) ya macOS — koi bhi jahan Node ho
- Node.js **18+** (installer khud install kar deta hai)
- `ssh` client — pinggy tunnels ke liye (`openssh-client`)
- Outbound internet

---

## 8. FAQ

**Kya yeh free hai?** Reo khud free + open source hai. Sirf tumhare provider ka
usage lagta hai — Groq/OpenRouter free tier se ₹0 mein chalta hai.

**Data kahan jaata hai?** Files/commands tumhare VPS pe hi rehte hain. Sirf chat
tumhare provider ko jaati hai.

**Pinggy link kitni der chalta hai?** Free tunnel ~60 min. Band ho to dobara `/link <port>`.

**Model tool-calling support karta hona chahiye?** Haan — agent tools use karta hai.
Groq ka Llama 3.3 70B / GPT-OSS, OpenRouter ke free Qwen3-Coder / DeepSeek achhe hain.

**Windows?** WSL2 use karo (`install.sh` wahi chalega).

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
src/setup.js     wizard
src/agent.js     tool-calling loop
src/llm.js       OpenAI-compatible streaming client
src/tools.js     file/shell/server/tunnel tools
src/repl.js      terminal UI
src/web.js  +  src/web/   dashboard (server + UI)
install.sh       one-line VPS installer
```

---

MIT © Reo Code · banaya gaya ek VPS, ek key, aur zero subscription ke liye.

---

## 10. Troubleshooting install

### `curl: Failed writing body` right after "Node.js 18+ not found"
Purana installer `curl … | bash -` se NodeSource script chalata tha; pipe ke andar pipe
hone se script aadhi kat jaati thi. **Ab fix ho chuka hai** (installer apna stdin alag
kar leta hai aur har downloaded helper ko file me save karke chalata hai). Phir bhi
purana version cache me ho to:

```bash
curl -fsSL -o /tmp/reo.sh https://raw.githubusercontent.com/siddhantpashte123-hub/reo/main/install.sh && bash /tmp/reo.sh
```

### Node install hi nahi ho raha (network/proxy)
```bash
# Node 20 manually, phir installer dobara
curl -fsSL https://nodejs.org/dist/v20.18.1/node-v20.18.1-linux-x64.tar.xz -o /tmp/node.tar.xz
sudo tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1
node -v   # v20.18.1
```

### Non-root user
Installer `sudo` use karta hai; password prompt ke liye terminal chahiye. Bina sudo:
```bash
REO_INSTALL_DIR=$HOME/.reo-app REO_BIN_DIR=$HOME/.local/bin \
  bash <(curl -fsSL https://raw.githubusercontent.com/siddhantpashte123-hub/reo/main/install.sh)
export PATH="$HOME/.local/bin:$PATH"
```

### Azure/AWS/GCP VM pe outbound block
Ports **443 + 80** outbound open hone chahiye (raw.githubusercontent.com,
deb.nodesource.com, nodejs.org, api.groq.com). Corporate proxy ho to:
```bash
export https_proxy=http://proxy:3128 http_proxy=http://proxy:3128
```


---

## 11. "Model not available (HTTP 404)" — kya karna hai

Providers models retire karte rehte hain (Groq ne purane Llama ids hata diye).
Reo ab isko khud handle karta hai:

1. **Automatic** — 404 aaya to Reo live `/models` list se working id chunta hai,
   switch karta hai, config me save karta hai, phir jawab deta hai:
   ```
   ▲ Model "llama-3.3-70b-versatile" is gone — finding one that works…
   ✔ Switched to "openai/gpt-oss-120b" and saved it for next time.
   ```
2. **Manual** — jo ids tumhari key pe live hain:
   ```bash
   reo models          # poori list, current model ● marked
   reo model <id>      # choose
   reo heal            # ya khud dhoondhne do
   reo doctor          # provider OK?
   ```
3. **Error padho** — Reo ab provider ke asli shabd dikhata hai (*"provider said:
   The model … does not exist"*), isliye pata chalta hai:
   - *model … does not exist* → model badlo (`reo models`)
   - *404 Not Found / html* → base URL galat (should end in `/v1`)
   - *401/403* → API key galat → `reo setup --reset`
   - *ECONNREFUSED / fetch failed* → network/proxy → `curl -sI <baseUrl>/models`


---

## 12. Rate limit (HTTP 429) — kaise thik karein

Free tiers ki hard limits hoti hain (Groq free: **30 req/min, 8,000 tokens/min,
200,000 tokens/day** — ek agent turn me hi khatam ho jaata hai).

**Reo ab khud wait karta hai:** 429 aaya to provider ka `retry-after` padh ke
screen pe countdown dikhata hai aur **wahi turn continue** karta hai:

```
▲ Rate limited — waiting 23s, then continuing (attempt 1/3 · rate_limit)
```

65s se zyada wait ho to control tumhe deta hai (taaki terminal block na rahe).

**Stuck ho to sabse fast fix — provider badlo:**

```bash
reo setup --reset        # → 2) Google Gemini (free, 1,500 req/day, no card)
reo doctor               # → Provider OK
```

Ya chhota model / chhote tasks:

```bash
reo model openai/gpt-oss-20b      # kam tokens = kam throttling
```

Groq pe hi kaam karna ho: card add karo (limits ~10x), ya
`~/.reo/config.json` me `maxTokens` kam karo (4096 → 2048).


---

## 13. Gemini specifics (jisse log pareshan the)

| Symptom | Reason | Ab Reo kya karta hai |
|---|---|---|
| `This model models/gemini-2.5-flash is no longer available to new users` | Gemini `/models` **`models/` prefix** ke saath ids deta hai, aur chat payload me wahi prefix reject hota hai | ids ko normalize karta hai (`models/x` → `x`) dono jagah |
| `gemini-2.5-flash` 404 | pinned purane ids naye projects ke liye band | default ab **`gemini-flash-latest`** (alias jo retire nahi hota) |
| Auto-heal bhi 404 deta tha | provider ne jo id di, wahi chat me fail | heal ab **har candidate ko chat call se verify** karta hai, image/tts/embedding ids skip karta hai |
| Key warning | naye Gemini keys `AQ.Ab8RN6…` jaise hote hain (purane `AIza…`) | prefix check Gemini ke liye hata diya |
| Masked prompt ki line har character pe repeat | redraw prompt ko dobara print kar raha tha | single-line redraw (fixed) |

Manual fix agar kabhi phas jao:

```bash
reo models                 # bare ids (models/ prefix hata ke)
reo model gemini-flash-latest
reo heal                   # verify karke set karta hai
```


---

## 14. "verify connection" pe atak jata hai? (timeouts)

Pehle koi timeout nahi tha — provider chup rehta to spinner **hamesha** ghoomta. Ab har call bounded hai:

| Cheez | Default | Override |
|---|---|---|
| `/models` listing | 15s | `REO_TIMEOUT_MODELS` |
| verify / ping | 20s | `REO_TIMEOUT_PING` |
| reply ka pehla byte | 30s | `REO_TIMEOUT_REQUEST` |
| stream ke beech silence | 40s | `REO_TIMEOUT_IDLE` |
| `http_request` tool | 20s | `REO_TIMEOUT_HTTP` |
| dashboard ke API calls | 120s | — |

Behaviour:

- **503 / 5xx** → setup khud 2 baar retry karta hai (2s, 4s), phir hi error dikhata hai
- **timeout** → ek retry, phir `did not respond within 20s` + "Nothing was saved"
- **stream beech me ruk gaya** → `Reply stalled — no data for 40s` (aadha jawab dobara **nahi** bhejta)
- chat me retry hone par line: `▲ No answer yet — retrying in 2s (attempt 1/3 · timeout)`

Turant test:

```bash
reo doctor                     # ✔ Provider OK aana chahiye
curl -sS -m 10 -o /dev/null -w "%{http_code}\n" \
  https://generativelanguage.googleapis.com/v1beta/openai/models \
  -H "Authorization: Bearer $GEMINI_API_KEY"
```


---

## 15. `reo connect` — key paste, baaki sab automatic

```bash
reo connect              # sirf key maangta hai (masked, ek line)
reo connect AQ.Ab8RN6…   # ya seedha command line me
```

Andar kya hota hai:

1. **Provider key ki shakal se pata karta hai** — `AQ.`/`AIza` → Gemini, `gsk_` → Groq,
   `sk-or-` → OpenRouter, `sk-` → OpenAI
2. Shakal unknown ho to **har provider pe try** karta hai (jiska `/models` key accept kare)
3. Model **real chat call se verify** hota hai — retired id save hi nahi hota
4. Key + config save → `✔ Connected · model ✓ verified`

```
│ Connected  ·  zero questions, ready to build
│ provider   Google Gemini  (detected from key)
│ model      gemini-flash-latest ✓ verified
│ models     3 on your key · answered in 31ms
```

### Quota khatam? Provider apne aap badal jata hai

Agar Groq/Gemini/OpenRouter ka doosra key bhi saved hai:

```
↻ Out of quota on Google Gemini — switching to Groq (openai/gpt-oss-120b)
```

Wahi turn continue — 3×15s countdown nahi. (Sirf ek baar per run, clean step par,
aur naya model pehle verify hota hai.)

### `verify connection` pe atkna band

| Cheez | Timeout | Override |
|---|---|---|
| `/models` listing | 15s | `REO_TIMEOUT_MODELS` |
| verify / ping | 20s | `REO_TIMEOUT_PING` |
| reply ka pehla byte | 30s | `REO_TIMEOUT_REQUEST` |
| stream ke beech silence | 40s | `REO_TIMEOUT_IDLE` |
| `http_request` tool | 20s | `REO_TIMEOUT_HTTP` |

- **503 / 5xx** → setup 2 baar khud retry karta hai, phir hi error
- **timeout** → ek retry, phir `did not respond within 20s` + "Nothing was saved"
- **stream beech me ruk gaya** → `Reply stalled — no data for 40s` (aadha jawab dobara nahi bhejta)
- rate-limit line ab hamesha round: `▲ Rate limited — retrying in 6s (attempt 1/3)`


---

## 16. `HTTP 401 Missing Authentication header` — kyun aata hai

Iska matlab **key hi nahi mili**. Sabse common wajah: config me provider kuch aur
(`openrouter`) save hai, model kisi aur ka (`gemini-flash-latest`), aur us provider
ka key `.env` me nahi hai. Purana code chupchaap request bhej deta tha → provider 401 deta.

Ab Reo shuru me hi pakad leta hai:

```
✖ Config points at openrouter, but no API key is saved for it.
  That is why the provider answers HTTP 401 (missing authentication header).
  Fix in one step: reo connect   ·   paste a key, provider + model re-sync automatically
```

Aur agar model provider se match nahi karta:

```
✖ Model "gemini-flash-latest" belongs to Google Gemini, but your provider is OpenRouter.
  Fix it with one command: reo connect
```

`reo connect` provider badalne par **purana config saaf** kar deta hai (naam/agent/web
settings rehte hain) — aadha-adhoora mix kabhi nahi bachta.

**Turant fix:**
```bash
reo connect                 # key paste karo, sab re-sync ho jayega
```
