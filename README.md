# WhatsAppBot
WhatsApp bot with AI, running 24/7 on a Raspberry Pi.

---

## Current Status (updated 2026-10-17)

| Component | Status |
|---|---|
| Bot number 053-371-5312 (WhatsApp Business app) | Done, linked via pairing code |
| n8n (self-hosted, Docker on Raspberry Pi, Debian trixie) | Done, `restart: always` |
| n8n workflow (Webhook, AI Agent, OpenAI, Memory, Respond) | Built and published |
| OpenAI `gpt-4o-mini` credential in n8n | Done |
| Baileys bridge (`bridge.js`) | Running, relays `!ask` messages |
| Per-group memory | Done (Simple Memory, session = group ID, last 10 messages) |
| Reply format fix (Expression mode) | Needs `{ { reply: $json.output } }` in Expression mode, not Fixed |
| Bridge under pm2 (process `wabot`) | Done; run `pm2 startup` + `pm2 save` once for reboot autostart |
| Project folder | `~/WhatsAppBot` (git repo; old `~/wabot` retired) |
| Per-group system prompts (Step 7) | Not started |
| Permanent SIM / VPS move | Later |

---

## Architecture (as built)

```
WhatsApp Group  <-->  Baileys bridge (Node.js, Raspberry Pi)  <-->  n8n (Docker, same Pi)  <-->  OpenAI gpt-4o-mini
```

- The bridge links the Business number as a companion device (pairing code, no QR).
- On each message that contains `!ask`, the bridge POSTs `{groupId, sender, text}` to `http://localhost:5678/webhook/whatsup`.
- n8n answers synchronously with `{ "reply": "..." }` through the Respond to Webhook node, and the bridge sends it to the chat as a quoted reply.
- Cloud n8n was dropped: the Cloud plan has no free tier beyond a trial, so everything is self-hosted.

---

## Setup Log (what was done)

### 1. Raspberry Pi prerequisites
```bash
sudo apt update
sudo apt install -y docker-compose nodejs npm git
node -v          # 20.x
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
    volumes: [n8n_data:/home/node/.n8n]
volumes:
  n8n_data:
```
Start: `cd ~/WhatsAppBot && docker-compose up -d` then open http://localhost:5678. The "code sandbox" and "Assistant" setup dialogs are optional and can be skipped.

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
curl -X POST http://localhost:5678/webhook-test/whatsup -H 'Content-Type: application/json' -d '{"groupId":"test","text":"!ask hi"}'
```

Workflow JSON (import via n8n menu, Import from File; re-select the OpenAI credential after import; node/typeVersion numbers may need a small adjustment on a newer n8n):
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
      "position": [
        0,
        0
      ]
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
      "position": [
        300,
        0
      ]
    },
    {
      "parameters": {
        "model": {
          "__rl": true,
          "mode": "id",
          "value": "gpt-4o-mini"
        },
        "options": {}
      },
      "name": "OpenAI Chat Model",
      "type": "@n8n/n8n-nodes-langchain.lmChatOpenAi",
      "typeVersion": 1.2,
      "position": [
        200,
        220
      ]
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
      "position": [
        400,
        220
      ]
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
      "position": [
        650,
        0
      ]
    }
  ],
  "connections": {
    "Webhook": {
      "main": [
        [
          {
            "node": "AI Agent1",
            "type": "main",
            "index": 0
          }
        ]
      ]
    },
    "AI Agent1": {
      "main": [
        [
          {
            "node": "Respond to Webhook",
            "type": "main",
            "index": 0
          }
        ]
      ]
    },
    "OpenAI Chat Model": {
      "ai_languageModel": [
        [
          {
            "node": "AI Agent1",
            "type": "ai_languageModel",
            "index": 0
          }
        ]
      ]
    },
    "Simple Memory": {
      "ai_memory": [
        [
          {
            "node": "AI Agent1",
            "type": "ai_memory",
            "index": 0
          }
        ]
      ]
    }
  },
  "settings": {}
}
```

### 5. Baileys bridge
```bash
cd ~/WhatsAppBot
npm i @whiskeysockets/baileys pino
```
Folder layout: `bridge.js`, `docker-compose.yml`, `n8n_whatsapp_workflow.json`, `README.md`, `package.json`, plus `auth_info/` and `node_modules/` (both in `.gitignore`).

First-time link:
1. `rm -rf auth_info` (only for a fresh pairing)
2. `node bridge.js` and leave it running.
3. Phone: WhatsApp Business, Settings, Linked Devices, Link a Device, "Link with phone number instead", enter the printed code.
4. A `closed, code 515` once is normal; wait for `CONNECTED`.

`~/WhatsAppBot/bridge.js`:
```javascript
for (const k of ['info', 'warn']) { const o = console[k]; console[k] = (...a) => { if (typeof a[0] === 'string' && /session|prekey/i.test(a[0])) return; o(...a); }; }
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const pino = require('pino');

const PHONE = '972500000000';
const N8N = 'http://localhost:5678/webhook/whatsup';

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState('auth_info');
  const sock = makeWASocket({ auth: state, logger: pino({ level: 'silent' }) });

  let asked = false;
  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (u) => {
    const { connection, lastDisconnect, qr } = u;
    if (!asked && !sock.authState.creds.registered && (qr || connection === 'connecting')) {
      asked = true;
      await new Promise(r => setTimeout(r, 2000));
      try { console.log('PAIRING CODE:', await sock.requestPairingCode(PHONE)); }
      catch (e) { console.log('pairing failed:', e.message); asked = false; }
    }
    if (connection === 'open') console.log('CONNECTED');
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      console.log('closed, code', code);
      if (code !== DisconnectReason.loggedOut) setTimeout(start, 2000);
      else console.log('Logged out. Delete auth_info and pair again.');
    }
  });

  sock.ev.on('messages.upsert', async ({ messages }) => {
    const m = messages[0];
    if (!m.message || m.key.fromMe) return;
    const text = m.message.conversation || m.message.extendedTextMessage?.text || '';
    if (!text.includes('!ask')) return;
    try {
      const r = await fetch(N8N, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groupId: m.key.remoteJid, sender: m.key.participant, text })
      });
      const { reply } = await r.json();
      if (reply) await sock.sendMessage(m.key.remoteJid, { text: reply }, { quoted: m });
    } catch (e) { console.error('error:', e.message); }
  });
}

process.on('unhandledRejection', e => console.error('unhandled:', e?.message || e));
start();
```
Trigger: any message containing `!ask`. The `auth_info/` folder is the WhatsApp session: back it up and never commit it.

---

## Restart Procedure (after rebooting the Raspberry Pi)

One-time setup so it all starts by itself:
```bash
sudo systemctl enable docker
sudo npm i -g pm2
cd ~/WhatsAppBot && pm2 start bridge.js --name wabot
pm2 save
pm2 startup        # run the sudo command it prints, then: pm2 save
```

After every reboot, check in this order:
1. `docker ps` shows the n8n container. If not: `cd ~/WhatsAppBot && docker-compose up -d`.
2. Open http://localhost:5678 and confirm the workflow toggle is Published/Active.
3. `pm2 list` shows exactly one `wabot`, online. If not: `cd ~/WhatsAppBot && pm2 start bridge.js --name wabot`. **Never run `node bridge.js` by hand while pm2 runs it** (see code 440 below).
4. `pm2 logs wabot --lines 30` should show `CONNECTED`.
5. Send `!ask hello` to the bot number from another phone.

If the logs say logged out: `pm2 stop wabot && rm -rf ~/WhatsAppBot/auth_info && node bridge.js`, then re-pair with a new code.

Useful commands: `pm2 restart wabot`, `docker logs -f $(docker ps -q --filter ancestor=n8nio/n8n)`, n8n Executions tab for workflow errors.


## Moving the project folder / n8n data

Docker names the n8n volume after the folder, so a new folder starts with an empty n8n. To keep the old workflow and credential, point the compose file at the old volume (`docker volume ls | grep n8n`):
```yaml
volumes:
  n8n_data:
    external: true
    name: wabot_n8n_data
```
Alternative: import `n8n_whatsapp_workflow.json`, re-select the OpenAI credential, and Publish.

## Git hygiene
`.gitignore` must contain:
```
node_modules/
auth_info/
.env
```
`auth_info/` is the live WhatsApp session. If it was ever pushed, remove it from the repo and re-pair (unlink the device on the phone).

---

## Troubleshooting Seen So Far

- `docker compose` unknown: use `docker-compose` on this Debian.
- `npm: command not found`: `sudo apt install -y nodejs npm git`.
- `Connection Closed` crash on pairing: old script requested the code before the socket was ready; use the current script.
- Reply shows `{{ $json.output }}` literally: Response Body is in Fixed mode; switch to Expression and Publish again.
- `closed, code 440` looping (connection replaced): two bridge processes share one session, e.g. pm2 plus a manual `node bridge.js`, or an old copy in the previous folder. Fix: `pkill -f bridge.js; pm2 restart wabot`; then `pgrep -af bridge.js` must show one line.
- Huge `Closing session: SessionEntry {...}` logs: harmless libsignal output that includes key material; never share it. Filtered by the first line of `bridge.js`.
- `pm2: command not found`: `sudo npm i -g pm2`.
- `pm2 start`: "Script already launched": it is already running; use `pm2 restart wabot`.
- Memory resets when n8n restarts (Simple Memory is in RAM); use Postgres Chat Memory if that matters.

---

## Original Plan (kept for reference)

### Project Goal
An AI bot that acts like an independent contact, a separate WhatsApp number with its own name and picture, added to multiple groups, with fixed instructions, running 24/7.

### Number: trial then permanent
- Done differently than planned: a real number (053-371-5312) with the WhatsApp Business app was used instead of 5SIM/GrizzlySMS.
- Permanent option still valid: a dedicated physical SIM from a local carrier gives the most reliable long-term number.
- Risk: WhatsApp prohibits unofficial automation; use a number you can afford to lose, reply only on `!ask`/mentions, and avoid fast or high-volume messages.

### Later: VPS
Hetzner, DigitalOcean or Lightsail (about 4-5 EUR/month), Ubuntu, same compose file. Copy `docker-compose.yml`, `bridge/` and `auth_info/`, stop the Pi bridge first (only one session can use the link).

### n8n limits
- Cloud: paid plans only after trial (Starter about 20 EUR/month, 2.5k executions).
- Self-hosted Community: no execution limit, no multi-user roles or SSO; fair-code license (no reselling).
- The official WhatsApp Cloud API does not suit regular groups; hence Baileys.

### Model choice
GPT-4o-mini (0.15 / 0.60 USD per M tokens in/out) chosen for cost and Hebrew support. Alternatives: Gemini Flash-Lite / DeepSeek (cheaper), Claude Haiku 4.5 (about 7-8x more), Ollama (needs 16 GB RAM or 8 GB+ VRAM GPU).

### Roadmap
- Step 7: per-group system prompt. Pass `groupId` (already sent by the bridge); in n8n use a Switch node or lookup table `{group_id: system_prompt}` and feed it to the agent's System Message; test 2-3 groups for leakage.
- Step 8: per-group memory. Done with Simple Memory keyed by group ID; upgrade to Postgres/SQLite for persistence across restarts.

### Open decisions
- Wording of the system prompt per group.
- Exact trigger keywords (currently `!ask`).
- Memory DB (Simple Memory vs Postgres) and history length.
- When to move to a permanent SIM and/or VPS.
