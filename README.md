# WhatsAppBot

WhatsApp bot with AI, running 24/7 on a Raspberry Pi.

- Installation, operation and troubleshooting: this file.
- What the code does in detail (message flow, prompts, nightly job, data, limitations): [ARCHITECTURE.md](ARCHITECTURE.md).

---

## Goals

1. **Long-term message recall.** When someone addresses the bot or asks about the past, it can search, find and quote earlier messages from the chat, including messages from months ago.
2. **A personality profile for each group member.** The bot gathers a personality text about each person in the group. The text is updated over time as the person writes, and the bot shows it in the group when asked.

---

## Current Status (updated 2026-10-26)

| Component | Status |
|---|---|
| Bot number (WhatsApp Business app, set in `BOT_PHONE`) | Done, linked via pairing code |
| n8n (self-hosted, Docker on Raspberry Pi, Debian trixie) | Done, `restart: always` |
| n8n workflow (Webhook, AI Agent, OpenAI, Memory, Respond) | Built and published |
| OpenAI `gpt-4o-mini` credential in n8n | Done |
| Baileys bridge (modular, `bridge.js` + `src/`) | Running under pm2, SQLite storage |
| Direct-chat mode (replies without the trigger word) | Done, owner + `DIRECT_ALLOW` list |
| Group mode (trigger word `סרגיי`) | Done |
| Opinion profiles + daily summaries | Done, nightly at 22:00 Israel time |
| Terminal commands via `$` from the owner's phone | Done |
| Chat search API for the agent (`/search`) | Code done; needs the n8n tool (see "Chat search tool") |
| Per-group system prompts | Not started |
| Permanent SIM / VPS move | Later |

---

## Project layout

```
WhatsAppBot/
  bridge.js            Entry point: starts the search API, the daily job and WhatsApp
  src/
    config.js          Every setting and environment variable
    state.js           Shared runtime state (socket, stopping flag)
    logging.js         Hides libsignal log lines that can contain key material
    util.js            Small helpers (ids, local time, ANSI stripping)
    db.js              SQLite setup, queries, one-time import of old JSON history
    access.js          Who is the owner / who may chat directly
    commands.js        Owner "$" terminal commands
    search.js          Chat search + HTTP API used by the n8n tool
    ai.js              n8n call, prompt building, profile text
    messages.js        Handling of every incoming message
    summary.js         Nightly summary, opinion profiles, pruning
    whatsapp.js        Connection, pairing, reconnect, message queue
  auth_info/           WhatsApp session (back up, never commit)
  bot.db               SQLite database (created on first start)
  history/             Old JSON history, imported once into bot.db
  docker-compose.yml   n8n
  ARCHITECTURE.md      Detailed behaviour reference
  README.md            This file
```

Add `auth_info/`, `bot.db*`, `history/` and `node_modules/` to `.gitignore`.

---

## Architecture (short version)

```
WhatsApp (groups + direct chats)
        |
        v
Baileys bridge (Node.js, Raspberry Pi, /home/yakov/WhatsAppBot)
   |                       ^
   | prompt                | /search (token, chat id from the workflow)
   v                       |
n8n (Docker, same Pi)  --> agent tool
   |
   v
OpenAI gpt-4o-mini
```

- The bridge links the Business number as a companion device (pairing code, no QR).
- Every text message is stored in SQLite (`bot.db`).
- The bridge decides whether to answer, builds a prompt (opinion profiles + optional recent messages) and POSTs `{groupId, chatId, sender, text}` to `http://localhost:5678/webhook/whatsup`.
- n8n answers synchronously with `{ "reply": "..." }`; the bridge sends it back to the chat.
- The agent can look up older messages of the same chat through a search tool that calls the bridge's `/search` API.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the full flow.

---

## How the bot behaves

### Direct chats (one-to-one)

- Replies to every message from the owner (`OWNER_PHONE`) and anyone in `DIRECT_ALLOW`, without the trigger word.
- Uses that person's saved opinion profile.
- Messages from people not on the allowlist are saved but never answered (no OpenAI cost for replies).

### Group chats

- Silent unless a message contains `סרגיי`.
- When triggered, uses the saved profiles of up to 12 participants.
- Example: "סרגיי, מה העמדה של דני?" uses what the bot has learned about that person.

### Opinion profiles and daily summaries

- At 22:00 Israel time the bridge summarizes each active chat's new messages, updates each participant's profile and logs dated changes of opinion.
- Groups also get a short daily summary message. Direct chats are updated silently.
- Chats with fewer than 3 new messages from people are skipped.
- A failed summary is skipped until the next day (no retry loop).

### Terminal commands (owner only)

- A direct message starting with `$` from the owner's phone runs as a shell command on the Pi.
- Output (stdout, stderr, exit code) comes back as a monospace reply: chunks of 3000 characters, at most 3 chunks.
- 10-second timeout, 1 MB output buffer. Each command runs in a fresh shell.
- Never works in groups or from other people. Commands are never stored or sent to OpenAI.

---

## Configuration (environment variables)

| Variable | Default | What it does |
|---|---|---|
| `OWNER_PHONE` | empty | Owner's number, digits only, country code, no + or leading 0 (e.g. `9725XXXXXXXX`). Empty = `$` commands disabled |
| `BOT_PHONE` | empty | The bot's own number, same format. Needed for pairing |
| `OWNER_LIDS` | empty | Owner's LID ids, comma separated (when WhatsApp shows you as `...@lid`) |
| `DIRECT_ALLOW` | empty | Other people allowed to chat directly (phones or LIDs), comma separated |
| `SUMMARY_HOUR` | `22` | Local hour of the nightly job |
| `TZ_NAME` | `Asia/Jerusalem` | Timezone for the nightly job |
| `RECENT_MESSAGES` | `0` | Number of latest messages pasted into each prompt (0 = rely on the search tool) |
| `BOT_API_TOKEN` | empty | Secret for the search API. Not set = search API disabled |
| `API_PORT` | `3001` | Search API port |
| `BIND_HOST` | `0.0.0.0` | Address the search API listens on |

Fixed values (trigger word, n8n URL, limits) are in `src/config.js`. Phone numbers are never in the code: put them in `ecosystem.config.js`, which is not committed.

Example (set everything at once, then save so it survives a reboot):

```bash
cd /home/yakov/WhatsAppBot
OWNER_PHONE=9725XXXXXXXX BOT_PHONE=9725YYYYYYYY DIRECT_ALLOW=972521111111,972522222222 BOT_API_TOKEN=your-long-secret \
  pm2 restart wabot --update-env
pm2 save
```

Variables must be repeated in full each time. For a permanent setup use an `ecosystem.config.js`:

```javascript
module.exports = {
  apps: [{
    name: 'wabot',
    script: 'bridge.js',
    env: {
      OWNER_PHONE: '9725XXXXXXXX',   // your number
      BOT_PHONE: '9725YYYYYYYY',     // the bot's number
      OWNER_LIDS: '',
      DIRECT_ALLOW: '',
      BOT_API_TOKEN: 'your-long-secret'
    }
  }]
};
```

Then `pm2 delete wabot && pm2 start ecosystem.config.js && pm2 save`. Do not commit this file if it contains the token.

---

## Storage

`bot.db` (SQLite, WAL mode, about 4 MB cache):

- `messages`: every text message (chat, id, time, sender, text)
- `profiles`: per person and chat, the current opinion notes
- `opinion_log`: dated changes of opinion
- `meta`: bookkeeping (last summary, prune day, import flag, search index version)
- `bot_memory`: facts the bot keeps about itself (shared across chats)
- `messages_fts`: full-text search index of `messages` (built automatically on start; see `src/hebrew.js`)
- `name_aliases`: nicknames / Hebrew spellings of WhatsApp names (`דנה` = `Dana`), used by search and shown in the prompt

Messages older than 365 days are deleted daily; profiles and opinion history are kept.

### Search and nicknames

**Recall:** every time the bot answers, the bridge searches the chat's whole history for the topic words of the message (question words like מה, אמר, על are ignored) and adds the best `AUTO_SEARCH_RESULTS` (12) matches to the prompt, so "סרגיי מה בן אמר על X?" works even months later. The agent can still search more with its tool.

The chat search (used for recall and by the agent's `search_chat_history` tool) uses SQLite full-text search. Each message is indexed with every word in all its forms without Hebrew prefixes (ו ה ש ב ל מ כ), so `מזרחים` finds `והמזרחים`; endings are handled at query time (`דוחות` finds `דו"ח`). A keyword or `person` that is a nickname also matches that person's own messages. If the full-text search finds nothing, the old substring search runs as a fallback.

The agent chooses the search parameters itself from the question: `q` (keywords, may be empty), `person`, `from` / `to` (local dates `YYYY-MM-DD`), `hours`, `order` (`oldest` for the first message, `newest` for the latest, `relevance` for best topic matches) and `limit` (up to 150). Examples: "the first message in the group" → empty `q`, `order=oldest`; "the first thing דנה wrote" → `person=דנה`, `order=oldest`, `limit=1`; "what was said yesterday about the fine" → `q=דוח` with yesterday as `from` and `to`. The bot's own replies are never searchable; asking for them returns a hint to search again without `person`.

Nicknames live in `bot.db` (not in git, since they are real names). Changes apply immediately:

```bash
node scripts/aliases.js list
node scripts/aliases.js add דנה Dana        # alias, then the WhatsApp name as shown in the chat
node scripts/aliases.js remove דנה
```

From the phone: `$ node ~/WhatsAppBot/scripts/aliases.js add דנה Dana`.

**Important:** `better-sqlite3` is pinned to version 11 (`^11.0.0`). Version 13 needs Node 22 and segfaults on this Pi's Node 20.

Useful checks (Node one-liners, no `sqlite3` CLI needed):

```bash
cd /home/yakov/WhatsAppBot
node -e "const d=require('better-sqlite3')('bot.db');console.log(d.prepare('SELECT chat,COUNT(*) n FROM messages GROUP BY chat').all())"
node -e "const d=require('better-sqlite3')('bot.db');console.log(d.prepare('SELECT chat,name,notes FROM profiles').all())"
```

---

## Setup Log (what was done)

### 1. Raspberry Pi prerequisites
```bash
sudo apt update
sudo apt install -y docker-compose nodejs npm git build-essential python3
node -v          # 20.19.2
uname -m         # aarch64
```
Notes: on Debian trixie `docker-compose-plugin` does not exist; the package is `docker-compose` (command: `docker-compose`). If you get a permission error: `sudo usermod -aG docker $USER && newgrp docker`.

### 2. n8n in Docker
File `~/WhatsAppBot/docker-compose.yml`:
```yaml
services:
  n8n:
    image: n8nio/n8n
    restart: always
    ports: ["5678:5678"]
    environment:
      - GENERIC_TIMEZONE=Asia/Jerusalem
    extra_hosts:
      - "host.docker.internal:host-gateway"
    volumes: [n8n_data:/home/node/.n8n]
volumes:
  n8n_data:
```
Start: `cd ~/WhatsAppBot && docker-compose up -d`, then open http://localhost:5678. The `extra_hosts` line lets n8n reach the bridge's search API from inside Docker.

### 3. OpenAI
1. platform.openai.com, add billing, create an API key (shown once).
2. Set a monthly usage limit (about $5).
3. In n8n the key lives in the "OpenAI account" credential (attached to the OpenAI Chat Model node). Never put the key in this file or in git.

### 4. n8n workflow
Chain: Webhook, AI Agent1, Respond to Webhook. The OpenAI Chat Model and Simple Memory attach to the agent's bottom sockets.

| Node | Key settings |
|---|---|
| Webhook | POST, path `whatsup`, Respond = "Using 'Respond to Webhook' Node" |
| AI Agent1 | Source for Prompt = Define below, prompt `{{ $('Webhook').item.json.body.text }}` |
| OpenAI Chat Model | credential "OpenAI account", model `gpt-4o-mini`, Use Responses API = off |
| Simple Memory | Session ID = Define below, key `{{ $('Webhook').item.json.body.groupId }}`, window 10 |
| Respond to Webhook | Respond With = JSON, Response Body in **Expression** mode: `{{ { reply: $json.output } }}` |

Important: the Response Body must be switched to Expression. In Fixed mode the bot replies with the literal text of the expression. The workflow must be **Published** for the production URL (`/webhook/whatsup`) to work; the test URL (`/webhook-test/whatsup`) only works while "Listen for test event" is active.

Test without WhatsApp:
```bash
curl -X POST http://localhost:5678/webhook-test/whatsup -H 'Content-Type: application/json' -d '{"groupId":"test","chatId":"test","text":"hi"}'
```

Workflow JSON (import via n8n menu, Import from File; re-select the OpenAI credential after import; node/typeVersion numbers may need a small adjustment on a newer n8n). It contains the base chain only; add the search tool by hand (next section).
```json
{
  "name": "WhatsApp Bot",
  "nodes": [
    {
      "parameters": {
        "httpMethod": "POST",
        "path": "whatsup",
        "responseMode": "responseNode",
        "options": {}
      },
      "name": "Webhook",
      "type": "n8n-nodes-base.webhook",
      "typeVersion": 2,
      "position": [0, 0]
    },
    {
      "parameters": {
        "promptType": "define",
        "text": "={{ $('Webhook').item.json.body.text }}",
        "options": {
          "systemMessage": "You are a concise, practical assistant. Reply in the user's language."
        }
      },
      "name": "AI Agent1",
      "type": "@n8n/n8n-nodes-langchain.agent",
      "typeVersion": 2,
      "position": [300, 0]
    },
    {
      "parameters": {
        "model": { "__rl": true, "mode": "id", "value": "gpt-4o-mini" },
        "options": {}
      },
      "name": "OpenAI Chat Model",
      "type": "@n8n/n8n-nodes-langchain.lmChatOpenAi",
      "typeVersion": 1.2,
      "position": [200, 220]
    },
    {
      "parameters": {
        "sessionIdType": "customKey",
        "sessionKey": "={{ $('Webhook').item.json.body.groupId }}",
        "contextWindowLength": 10
      },
      "name": "Simple Memory",
      "type": "@n8n/n8n-nodes-langchain.memoryBufferWindow",
      "typeVersion": 1.3,
      "position": [400, 220]
    },
    {
      "parameters": {
        "respondWith": "json",
        "responseBody": "={{ { reply: $json.output } }}",
        "options": {}
      },
      "name": "Respond to Webhook",
      "type": "n8n-nodes-base.respondToWebhook",
      "typeVersion": 1.1,
      "position": [650, 0]
    }
  ],
  "connections": {
    "Webhook": { "main": [[{ "node": "AI Agent1", "type": "main", "index": 0 }]] },
    "AI Agent1": { "main": [[{ "node": "Respond to Webhook", "type": "main", "index": 0 }]] },
    "OpenAI Chat Model": { "ai_languageModel": [[{ "node": "AI Agent1", "type": "ai_languageModel", "index": 0 }]] },
    "Simple Memory": { "ai_memory": [[{ "node": "AI Agent1", "type": "ai_memory", "index": 0 }]] }
  },
  "settings": {}
}
```

### 5. Chat search tool (optional but recommended)

The agent can search the stored messages of the current chat instead of receiving a long history in every prompt.

1. Start the bridge with a secret: `BOT_API_TOKEN=your-long-secret pm2 restart wabot --update-env && pm2 save`. The log shows `Search API listening on 0.0.0.0:3001`.
2. Make sure the `extra_hosts` line from step 2 is in `docker-compose.yml`, then `docker-compose up -d`.
3. In n8n add an **HTTP Request Tool** node to the AI Agent's tools socket:

| Setting | Value |
|---|---|
| Name | `search_chat_history` |
| Description | Searches stored messages of the current chat. Use it to find what was said earlier, by keywords, person or time. Leave keywords empty to get the latest messages. |
| Method and URL | GET `http://host.docker.internal:3001/search` |
| Header | `x-bot-token` = your secret |
| Query `chat` | Expression, NOT model-set: `{{ $('Webhook').item.json.body.chatId }}` |
| Query `q` | Let the model define: search keywords, can be empty |
| Query `person` | Let the model define: sender name, optional |
| Query `hours` | Let the model define: only the last N hours, optional |
| Query `limit` | Let the model define: number of results, max 30 |

4. Publish the workflow again.

Test the API from the Pi:
```bash
curl -s -H "x-bot-token: your-long-secret" "http://localhost:3001/search?chat=123456789012345@lid&q=היי"
```
A wrong token returns `unauthorized`. Then ask the bot about something said days ago and check in the n8n Executions tab that the tool was called.

Security: the model must never choose `chat`; keep it as a fixed expression from the webhook. The API listens on all interfaces so Docker can reach it; the token is the only protection. Use `BIND_HOST` (the Docker gateway IP, from `docker network inspect bridge | grep Gateway`) or a firewall rule to narrow it.

Until the tool exists, you can keep the old behaviour with `RECENT_MESSAGES=40`.

### 6. Baileys bridge
```bash
cd /home/yakov/WhatsAppBot
npm init -y
npm i @whiskeysockets/baileys pino better-sqlite3@11
```
Put `bridge.js` in the project folder and the files from this repo's `src/` in `src/`.

First-time link:
1. `rm -rf auth_info` (only for a fresh pairing)
2. `node bridge.js` and leave it running.
3. Phone: WhatsApp Business, Settings, Linked Devices, Link a Device, "Link with phone number instead", enter the printed code.
4. A `closed, code 515` once is normal; wait for `CONNECTED`.

### 7. pm2 autostart
```bash
sudo npm i -g pm2
cd /home/yakov/WhatsAppBot
pm2 start bridge.js --name wabot
pm2 save
pm2 startup        # run the sudo command it prints, then: pm2 save
```

---

## Restart Procedure (after rebooting the Raspberry Pi)

1. `docker ps` shows the n8n container. If not: `cd ~/WhatsAppBot && docker-compose up -d`.
2. Open http://localhost:5678 and confirm the workflow toggle is Published/Active.
3. `pm2 status` shows `wabot` online. If not: `pm2 start wabot`.
4. `pm2 logs wabot --lines 30` shows `CONNECTED` (and `Search API listening` if `BOT_API_TOKEN` is set).
5. Send `היי` to the bot number from your phone (direct chat, no trigger needed).

If the logs say logged out: `pm2 stop wabot && rm -rf ~/WhatsAppBot/auth_info && node bridge.js`, then re-pair with a new code.

Useful commands:
- `pm2 restart wabot`, `pm2 logs wabot --lines 30`, `pm2 logs wabot --err --lines 30`
- `docker logs -f $(docker ps -q --filter ancestor=n8nio/n8n)`
- n8n Executions tab for workflow errors (the Webhook node's `body.text` shows the exact prompt the agent received)

---

## Testing checklist

Critical path first: 1, 2, 5, 11, 15, 17.

1. Bridge up: `pm2 status` online, logs show `CONNECTED`.
2. Direct chat, owner: send `היי` without his name, he replies.
3. Direct chat, another allowed number: they get a reply.
4. Direct chat, number not on the list: no reply, log shows `Direct chat ignored`.
5. Group with the trigger: `סרגיי, מה שלומך?` gets a quoted reply.
6. Group without the trigger: no reply.
7. Group opinions: after a summary has run, `סרגיי, מה העמדה של [name]?` answers from the profile or says it lacks information.
8. Direct opinions: tell him a fact, wait for the nightly job, ask what he knows about you.
9. Nightly summary in a group (needs 3+ new messages): `סיכום יומי:` appears; logs show `Summary done`.
10. Nightly update in a direct chat: nothing is posted, but `opinion_log` gets a row.
11. `$ uptime` from the owner: monospace output.
12. `$ ls /nonexistent`: output contains `[stderr]` and an exit code.
13. `$ sleep 15`: `[timed out after 10s]`.
14. `$ cd /tmp`: `(no output)`.
15. `$ uptime` from someone else: no reply, log shows `Command rejected`.
16. `$ uptime` in a group: no reply.
17. `pm2 restart wabot`, then ask about an earlier message: the history persists.
18. Message count after the first start is above zero (old history imported).
19. The same message delivered twice produces one reply and one stored row.
20. Long output (`$ journalctl --no-pager | head -200`): at most 3 chunks and `[output truncated]`.
21. Search API: the `curl` above returns lines; a wrong token returns `unauthorized`.
22. Search in a chat: ask about something said days ago; the n8n execution shows the tool call.

For the summary tests, set `SUMMARY_HOUR` to the current hour and restart instead of waiting until 22:00.

---

## Troubleshooting Seen So Far

- `docker compose` unknown: use `docker-compose` on this Debian.
- `npm: command not found`: `sudo apt install -y nodejs npm git`.
- `Connection Closed` crash on pairing: an old script requested the code before the socket was ready; use the current code.
- Reply shows `{{ $json.output }}` literally: Response Body is in Fixed mode; switch to Expression and Publish again.
- n8n Simple Memory resets when n8n restarts (it is in RAM). Messages and profiles in SQLite persist.
- `Segmentation fault` on start: `better-sqlite3@13` needs Node 22. Run `npm i better-sqlite3@11`.
- `MODULE_NOT_FOUND` for `better-sqlite3` in pm2 although `node -e "require('better-sqlite3')"` works: stale pm2 entry. Fix: `pm2 delete wabot && pm2 start bridge.js --name wabot && pm2 save`. Old lines in the error log can also be stale: `pm2 flush wabot`.
- Bot ignores direct messages without the trigger: check `OWNER_PHONE`; if the log shows `Direct chat ignored: ...@lid`, put the digits before `@lid` into `OWNER_LIDS`.
- Bot does not reply to a new person in a direct chat: add their number to `DIRECT_ALLOW`.
- `BOT_API_TOKEN not set: chat search API disabled` in the log: start with the variable and `--update-env`.
- n8n tool cannot reach the API: check the `extra_hosts` line and `docker-compose up -d`; if `ufw` is active, allow Docker's range to port 3001 (`sudo ufw allow from 172.16.0.0/12 to any port 3001`).
- Agent says it cannot find messages: try other keywords (Hebrew word forms differ), or leave `q` empty to read the latest messages.

---

## Original Plan (kept for reference)

### Project Goal
An AI bot that acts like an independent contact, a separate WhatsApp number with its own name and picture, added to multiple groups, with fixed instructions, running 24/7.

### Number: trial then permanent
- Done differently than planned: a real number with the WhatsApp Business app was used instead of 5SIM/GrizzlySMS.
- Permanent option still valid: a dedicated physical SIM from a local carrier gives the most reliable long-term number.
- Risk: WhatsApp prohibits unofficial automation; use a number you can afford to lose, reply only on triggers/mentions, and avoid fast or high-volume messages.

### Later: VPS
Hetzner, DigitalOcean or Lightsail (about 4-5 EUR/month), Ubuntu, same compose file. Copy `docker-compose.yml`, `bridge.js`, `src/`, `bot.db` and `auth_info/`, and stop the Pi bridge first (only one session can use the link).

### n8n limits
- Cloud: paid plans only after trial (Starter about 20 EUR/month, 2.5k executions).
- Self-hosted Community: no execution limit, no multi-user roles or SSO; fair-code license (no reselling).
- The official WhatsApp Cloud API does not suit regular groups; hence Baileys.

### Model choice
GPT-4o-mini (0.15 / 0.60 USD per M tokens in/out) chosen for cost and Hebrew support. Alternatives: Gemini Flash-Lite / DeepSeek (cheaper), Claude Haiku 4.5 (about 7-8x more), Ollama (needs 16 GB RAM or 8 GB+ VRAM GPU).

### Roadmap
- Per-group system prompt: pass `groupId`, use a lookup `{group_id: system_prompt}` in n8n and feed it to the agent's System Message; test 2-3 groups for leakage.
- Restrict the nightly job to groups and allowed direct chats (it currently profiles every stored chat).
- Better search for Hebrew (full-text search or fuzzy matching).

### Open decisions
- Wording of the system prompt per group.
- Whether to open direct chat to everyone (currently allowlist only).
- When to move to a permanent SIM and/or VPS.
