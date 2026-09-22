# WhatsAppBot
Whatsapp Bot with AI

# Plan: AI Bot for WhatsApp Groups (24/7)

## Project Goal
Build an AI-powered bot that acts like an **independent contact** — a separate WhatsApp number with its own name and profile picture, that can be added to multiple groups. Each bot has a fixed set of instructions (system prompt) and runs continuously 24/7.

---

## General Architecture

The bot has three main components:

1. **A separate WhatsApp number** — dedicated number for the bot, not your personal number. It behaves in a group exactly like a real contact: name, profile picture, "about".
2. **A bridge to WhatsApp** — a Node.js service using the **Baileys** library (or `whatsapp-web.js`) that connects to the separate account and relays messages via webhooks.
3. **The logic/AI engine** — **n8n** (self-hosted or cloud) running the workflow: receive message → check condition → send to a language model (OpenAI) → return the response to the group.

```
WhatsApp Group  <-->  Baileys Bridge (Node.js)  <-->  n8n Workflow  <-->  AI Model API
```

### The bot as a "contact" in multiple groups
There's no visual difference between the bot and a real person in a group — only its behavior differs. There's no meaningful technical limit on how many groups a single number can join (WhatsApp's general limit is around 2,000 groups per user), and all of them run from the same bridge session in parallel. The name, picture, and instructions stay consistent across every group the bot is added to.

---

## Getting a Number: Trial Phase → Permanent Phase

You are **not required** to buy a dedicated eSIM to get started. The plan below uses a two-phase approach: a near-zero-cost trial to validate the whole concept, then a move to a permanent number once the bot proves itself worth the investment.

### Trial phase (current decision): one-time SMS verification services

Services like **5SIM** or **GrizzlySMS** sell a virtual number for the sole purpose of receiving WhatsApp's one-time verification code (SMS or voice call), at a cost of under $1 per verification. You register the number with the service, receive the code, complete WhatsApp signup, and from that point on you are not "renting" the number long-term — you only paid for the verification moment itself.

**How it behaves afterward**: once verified, WhatsApp stays registered and active on that number indefinitely, as long as the bridge (Baileys) session remains linked and doesn't stay disconnected for an extended period.

**Risk to know about upfront**: if the session gets logged out (e.g. after a major WhatsApp update, a prolonged server outage, or repeated disconnects), you'll need to re-verify — and the original virtual number may no longer be available or active with the provider, potentially forcing a fresh start with a new number. This is an acceptable trade-off for a trial phase, and it's the main reason a real SIM has long-term value.

**Backup option**: WhatsApp sometimes flags known VoIP/virtual number ranges and blocks verification from them directly. If 5SIM doesn't work, GrizzlySMS is the natural fallback, and vice versa.

### Permanent phase (planned for later, once the bot proves its value): dedicated physical SIM

A second physical SIM from a local carrier (in Israel: Partner/Cellcom/Pelephone/Hot Mobile all offer SIM-only plans for a few shekels a month), used only to receive WhatsApp's verification. Minimal real cost, and 100% reliable since it's a genuine cellular number in your country — no dependency on a third-party VoIP service that could "die" or get flagged.

### Other alternatives considered (for reference)
- **Virtual/VoIP numbers** (Google Voice, TextNow, Hushed, MoreMins): Google Voice is US-only and not free; WhatsApp verification for VoIP numbers is unreliable and often fails or gets flagged. Not recommended as the primary path.
- **Linking as a companion device to your own WhatsApp account**: technically avoids a second number entirely, but the bot would then run under your name and photo — not compatible with the goal of a bot that does not operate under your identity.

---

## Step 1: Preparing the Number and Identity

- Get a number for the bot using the trial-phase approach above (5SIM/GrizzlySMS for verification).
- Register WhatsApp on that number, and set its own profile name and picture — this is what appears in the group, not your personal identity.
- Add this number as a participant to target groups at a later stage, after testing.
- Revisit the permanent-SIM option once the bot has proven useful and stable.

## Step 2: Setting Up a Server (VPS)

- Recommended providers: Hetzner / DigitalOcean / AWS Lightsail (low cost, ~€4-5/month is sufficient).
- OS: Ubuntu 22.04/24.04.
- Install Docker + Docker Compose:

```bash
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER
```

## Step 3: Running n8n (Self-Hosted) with Docker Compose

```yaml
services:
  n8n:
    image: n8nio/n8n
    restart: always
    ports:
      - "5678:5678"
    environment:
      - N8N_HOST=your-domain-or-ip
      - N8N_PROTOCOL=https
      - WEBHOOK_URL=https://your-domain/
    volumes:
      - n8n_data:/home/node/.n8n
volumes:
  n8n_data:
```

- A reverse proxy (Caddy or Nginx + Certbot) is recommended for proper HTTPS on a domain.
- `restart: always` ensures automatic startup after a crash or server reboot — this is the foundation for 24/7 uptime.

## Step 4: The WhatsApp Bridge (Baileys)

n8n has no built-in node supporting unofficial WhatsApp groups, so a separate service is required:

```bash
mkdir whatsapp-bridge && cd whatsapp-bridge
npm init -y
npm install @whiskeysockets/baileys qrcode-terminal axios express
```

- The bridge listens for incoming WhatsApp messages and POSTs them to n8n's webhook.
- The bridge also listens for a webhook from n8n containing a response, and sends it back to the group.
- Scan the QR code once, using the separate number (or use the pairing-code method as an alternative to scanning).
- Run the bridge with Docker/`restart: always` or pm2 as well, so it stays active 24/7.

## Step 5: Building the Basic Workflow in n8n

Suggested node sequence (basic version, uniform across all groups):

1. **Webhook node** — receives the message from the bridge.
2. **IF node** — checks whether the message contains a mention (`@bot`) or a defined command (e.g. `!ask`).
3. **AI node** (built-in OpenAI node, model `gpt-4o-mini`) — sends the text plus a fixed system prompt (the bot's tone, role, and constraints).
4. **HTTP Request node** — sends the response back to the bridge, which forwards it to the group.

Example bridge code skeleton (Node.js + Baileys):

```javascript
const { makeWASocket } = require('@whiskeysockets/baileys');
const OpenAI = require('openai');
const openai = new OpenAI({ apiKey: 'YOUR_KEY' });

sock.ev.on('messages.upsert', async ({ messages }) => {
  const msg = messages[0];
  const text = msg.message?.conversation || '';
  if (text.includes('@bot')) {
    const response = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [
        { role: 'system', content: 'You are a concise, practical technical assistant.' },
        { role: 'user', content: text }
      ]
    });
    await sock.sendMessage(msg.key.remoteJid, { text: response.choices[0].message.content });
  }
});
```

## Step 6: Staged Testing and Rollout

1. Add the bot's number to a small test group.
2. Verify the full path: WhatsApp → Baileys → n8n → AI model → back to the group.
3. Only after successful testing — add it to the actual target groups.

---

## Option: Start on n8n Cloud, Then Move to Self-Hosted

You can build and test all the logic on **n8n Cloud** (free) without any DevOps work, and migrate to self-hosted later.

### Migration Process (Manual, Not Automated)

1. **Export from Cloud**: Admin Panel → Manage → Export (JSON), or export a single workflow via the three-dot menu → Download.
2. **Import to self-hosted**: Import from File in the UI, or CLI: `n8n import:workflow --input=file.json`.
3. **Credentials do not transfer automatically** for security reasons — re-enter them manually (OpenAI/Anthropic keys, etc.).
4. After import, workflows are set to **inactive** — you need to re-activate them and update `WEBHOOK_URL` to match the new domain.
5. It's recommended to run both in parallel (Cloud + self-hosted) until fully tested, then shut down the Cloud instance.

**Note**: execution history does not transfer in the export — only the workflows themselves. This isn't critical to the bot's functionality.

---

## n8n Limitations to Know About

### n8n Cloud (Free Plan)
- Limited to **1,000 executions per month**; exceeding the quota pauses the workflow until the next cycle.
- No projects/folders, advanced permission management, or full technical support.
- An active group bot can burn through the quota quickly.

### Self-Hosted (Community Edition — Free)
- **No execution limit** — bounded only by your server's hardware.
- No multi-user management (separate roles/permissions).
- No SSO.
- No secure sharing of credentials/workflows between users (only manual export/import).
- Projects/folders — cloud only, or with an enterprise license.
- Fair-code licensing: running it for personal/business use is allowed; **reselling** it as an imitation SaaS service or white-labeling it is **not** allowed.

### WhatsApp-Specific Limitation
- n8n's official WhatsApp trigger (based on Meta's Cloud API) is limited to one webhook per Facebook App — this is a Meta limitation, not relevant if you work with Baileys/a custom webhook.
- The official WhatsApp Business API doesn't support regular groups well — it's meant for business-to-customer chats.

---

## Core Risks to Keep in Mind

- **Number ban**: WhatsApp's terms of service prohibit unofficial automation; usage that looks like spam (fast/high-volume messages) risks a ban. Use a number you can afford to lose, not one that matters to you — this is especially relevant during the trial phase.
- **Unofficial libraries**: Baileys and whatsapp-web.js are reverse-engineered and can break after WhatsApp updates — follow issues on their GitHub repos.
- **Response throttling**: don't let the bot reply to every message in a group — only to a mention or a defined command, to avoid annoyance and reduce ban risk.
- **Trial-number fragility**: a one-time verification number (5SIM/GrizzlySMS) may not be recoverable if the session logs out — factor this into how much you rely on the trial setup before moving to a permanent SIM.

---

## Choosing an AI Model

### Comparison of Leading Models (2026)

| Category | Model | Input $/M tokens | Output $/M tokens | Note |
|---|---|---|---|---|
| Maximum budget | Gemini 3.1 Flash-Lite / DeepSeek V4 Flash | ~0.10–0.14 | ~0.28–0.40 | Cheapest, reasonable quality for simple replies |
| Balanced (**chosen**) | **GPT-4o-mini** | 0.15 | 0.60 | Best cost/quality ratio, strong Hebrew support |
| Higher quality | Claude Haiku 4.5 | 1.00 | 5.00 | Stronger context understanding, but 7-8x more expensive |

### Real-World Cost
For a typical workload (10 million input tokens + 2 million output tokens per month — far more than a single regular group would generate): GPT-4o-mini costs about $2.70/month, Claude Haiku 4.5 about $20/month. For one or two groups replying only on mention, the actual cost is likely a few cents to a few dollars per month.

### Alternative: Ollama (Local Model, No API Cost)
- Runs open-source models (Llama, Qwen, DeepSeek) on your own server, no token cost, full privacy.
- **Hardware requirements**: a usable 7B-8B model needs 16GB RAM or a GPU with 8GB+ VRAM; larger models require a stronger GPU (24GB+ VRAM).
- The cheap VPS (2-4GB RAM) planned for n8n **is not sufficient** to run Ollama usefully — a response could take tens of seconds on CPU alone.
- Only worth it if you already have a machine/server with a good GPU running continuously; otherwise GPT-4o-mini is more cost-effective at negligible cost.

### Decision
**GPT-4o-mini is chosen** for the initial build — negligible cost, good speed, excellent Hebrew support, and already integrated into the code skeleton above.

---

## Practical Steps to Get Started with GPT-4o-mini

1. **Account + API key**: sign up at [platform.openai.com](https://platform.openai.com), add a payment method, create an API key on the API Keys page, and store it securely (it's shown only once).
2. **Budget protection**: set a Usage Limit on the OpenAI account (e.g. $5-10/month) to avoid a surprise bill if the bot ever gets stuck in a request loop.
3. **n8n Cloud to start**: sign up at [n8n.io](https://n8n.io) (free), build a basic workflow: Webhook → IF → **OpenAI node** (credential type "OpenAI API", model `gpt-4o-mini`) → HTTP Request.
4. **Initial test without WhatsApp**: send test text via the Webhook test URL and confirm the response comes back correctly, before connecting the Baileys layer.
5. Only once that works — connect the Baileys bridge (using the trial-phase number) and start testing with a real WhatsApp group (a small test group, as described in Step 6).

---

## Advanced Steps (Later in the Roadmap, After the Basic Version Works)

The following steps are only relevant once the basic bot (uniform system prompt, no memory) is working successfully in a test group. Both steps complement each other and can be built sequentially.

### Step 7: Group Identification (Group ID) and Per-Group System Prompt

**Goal**: allow the bot to behave differently in each group it's added to — for example, a formal tone in a work group versus a casual tone in a friends group — without building a separate bot for each group.

1. In the Baileys bridge, extract the `remoteJid` of the group from each incoming message (already present in Baileys' payload) and pass it as a separate field in the POST to n8n, alongside the message content.
2. In n8n, add a **Switch node** or a **lookup table** (e.g. a Set node with a fixed mapping, or an external table) that translates group ID → the appropriate system prompt.
3. Simple starting option: a static table/JSON object within the workflow defining `{group_id: system_prompt}` for each group the bot is in.
4. More advanced option for later: a Postgres/Airtable table that lets you edit a group's system prompt without touching the workflow itself.
5. Pass the selected system prompt as a dynamic parameter to the OpenAI node (instead of fixed text), so each group gets its own customization.
6. Test with 2-3 test groups with different system prompts to confirm there's no "leakage" between configurations.

### Step 8: Per-Group Conversation History (Memory)

**Goal**: allow the bot to "remember" context within a conversation in each group, instead of replying to every message in complete isolation — so it can give follow-up answers, recall what was said a few messages back, etc., without mixing context between different groups.

1. Set up a lightweight database (SQLite for a small project, or Postgres for something more robust) with a table whose primary key is the group ID.
2. Each row holds: group ID, a list of recent messages (or a conversation summary), and a timestamp.
3. In n8n, add a **Postgres/SQLite node** before the AI call: fetch the relevant history for the current group (e.g. the last 10 messages).
4. Build the messages array sent to the OpenAI node to include: the system prompt (from the previous step) + the retrieved conversation history + the current message.
5. After receiving the AI's response, add a node that updates the history table (appending the new message and the bot's reply).
6. Cap the amount of history retrieved (e.g. the last 10-15 messages only) to avoid overloading token usage on every call and to keep costs low.
7. Test with a group to confirm the bot actually "remembers" context within a conversation (e.g. a follow-up question referring to a previous answer), and that history resets/updates correctly between different groups.

---

## Open Decisions (For Later Discussion)
- Wording of the initial basic system prompt (tone, role, constraints) before expanding to per-group customization.
- Starting on n8n Cloud for testing, or moving directly to self-hosted.
- Exact structure of commands/keywords used to trigger the bot in a group.
- Choice of database for memory (SQLite vs. Postgres) and the optimal history length to retain.
- Timing for moving from the trial verification number to a permanent physical SIM.
</content>
