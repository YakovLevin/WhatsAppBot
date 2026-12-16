# WhatsAppBot: what the implementation does

This document describes the bridge as built (modular version). It is the reference for behaviour; the README covers installation and operations.

## 1. Purpose

A WhatsApp contact ("סרגיי") that runs on a Raspberry Pi. It stores the text of every chat it can see, answers questions with an AI model (OpenAI via n8n), keeps evolving notes about each person's opinions, posts a short daily summary in groups, and lets the owner run terminal commands on the Pi from WhatsApp.

## 2. Components

| Component | Role |
|---|---|
| Baileys bridge (Node.js, this repo) | Connects to WhatsApp as a linked device, stores messages, builds prompts, runs the nightly job, serves the search API |
| SQLite file `bot.db` | Messages, opinion profiles, opinion history, bookkeeping |
| n8n (Docker, same Pi) | Webhook, AI Agent, OpenAI model, Simple Memory, optional search tool |
| OpenAI `gpt-4o-mini` | Generates replies and the nightly summaries |
| pm2 | Keeps the bridge running and restarts it after a reboot |

## 3. Code layout

| File | Responsibility |
|---|---|
| `bridge.js` | Entry point. Starts the search API, the daily job and the WhatsApp connection; handles shutdown |
| `src/config.js` | Every setting and environment variable |
| `src/state.js` | Shared runtime state: current socket, stopping flag, reconnect timer |
| `src/logging.js` | Hides libsignal log lines that can contain key material |
| `src/util.js` | Small helpers: id parsing, ANSI stripping, local time formatting |
| `src/db.js` | Opens SQLite, creates tables, prepared queries, one-time import of old JSON history |
| `src/access.js` | Decides who is the owner and who may chat directly |
| `src/commands.js` | Runs owner `$` commands and sends the output back |
| `src/search.js` | Chat search and the HTTP API used by the n8n tool |
| `src/ai.js` | Calls n8n; builds the prompts and the profile text |
| `src/messages.js` | Handles every incoming message |
| `src/summary.js` | Nightly summary, opinion profile updates, pruning |
| `src/whatsapp.js` | Connection, pairing, reconnect logic, message queue |

## 4. Message flow

For every incoming WhatsApp message (processed one at a time, in order):

1. Ignore non-text messages, status broadcasts and chat types other than groups (`@g.us`) and direct chats (`@s.whatsapp.net`, `@lid`). Captions of images and videos count as text.
2. If the text starts with `$` and was not sent from the bot's own account, treat it as a command attempt:
   - Commands disabled (no valid `OWNER_PHONE`): ignore.
   - Sender is the owner in a direct chat: run it (section 6).
   - Anyone else: ignore; a rejected direct attempt is logged as `Command rejected from <chat>`.
   - A command attempt is never stored and never sent to OpenAI.
3. Store the message in `messages` (`INSERT OR IGNORE` on chat + message id). A duplicate delivery stops here.
4. Messages sent from the bot's own account (`fromMe`) are stored with sender `Bot/account owner` and never answered.
5. Decide whether to answer:
   - Group: only if the text contains the trigger word `סרגיי`.
   - Direct chat: only if the sender is the owner or on `DIRECT_ALLOW`. Otherwise the message stays stored and unanswered, and `Direct chat ignored` is logged.
6. Build the prompt (section 5), call n8n, send the reply, and store the reply as a message from `סרגיי (bot)`.
   - Group replies quote the triggering message; direct replies do not.

Errors in one message are logged and do not stop the queue.

## 5. What the AI receives

The bridge sends a POST to the n8n webhook with `groupId`, `chatId`, `sender` and `text`. The reply must be JSON `{ "reply": "..." }` within 120 seconds, otherwise the message fails and is logged.

The `text` is a prompt made of:

- Instructions: group mode (a participant of a group chat) or direct mode (a one-to-one partner).
- A hint describing the `search_chat_history` tool.
- Saved opinion profiles: in a group, up to 12 recently updated people with their last 3 history entries; in a direct chat, only that person.
- Optionally the latest N messages, if `RECENT_MESSAGES` is above 0 (default 0).
- The current local time and the current message with its sender name.

`groupId` is the chat id and keys n8n's Simple Memory (last 10 exchanges, held in RAM). `chatId` is the real chat id used by the search tool. For summary jobs `groupId` is `<chat>#summary`, which keeps summary prompts out of normal conversation memory.

## 6. Owner terminal commands

- Trigger: a direct message beginning with `$` from the owner (exact phone number in `OWNER_PHONE`, or a LID in `OWNER_LIDS`).
- Execution: the text after `$` runs in a shell in the home directory, with a 10-second timeout and a 1 MB output buffer. Colour codes are removed.
- Reply: stdout, then `[stderr]` output, then `[exit code N]` or `[timed out after 10s]`. Empty output becomes `(no output)`.
- Output is sent in monospace chunks of 3000 characters, at most 3 chunks, with `[output truncated]` if cut.
- Each command runs in its own shell, so state such as `cd` does not carry over.

## 7. Chat search

The search tool lets the agent query stored messages instead of receiving a long history.

- Endpoint: `GET /search` on `API_PORT` (default 3001), only if `BOT_API_TOKEN` is set. The token is sent in the `x-bot-token` header and compared in constant time.
- Parameters: `chat` (required), `q` (keywords), `person` (part of the sender's name), `hours` (only the last N hours), `limit` (default 15, maximum 30).
- Matching: keywords of 2 or more characters (up to 8), case-insensitive for Latin letters, substring match. A message matches if it contains any keyword; messages matching more keywords rank higher. With no keywords, it returns the latest messages.
- Output: one line per message, `[YYYY-MM-DD HH:MM] sender: text`, oldest first, text cut to 400 characters. No match returns `No matching messages found in this chat.`
- Scope: the n8n tool must take `chat` from the webhook body, not from the model. The API itself trusts whoever holds the token and can read any chat.

## 8. Opinion profiles and the nightly job

A timer runs every minute. Once the local hour reaches `SUMMARY_HOUR` (default 22, timezone `Asia/Jerusalem`), each chat is handled once per local day:

1. Take messages since the last summary of that chat (first run: the last 24 hours).
2. Skip the chat if fewer than 3 messages came from real people (not the bot, not the owner's own account).
3. Send up to 400 messages (transcript cut to the last 14,000 characters), the participant list and the existing profiles to the model, asking for JSON.
4. Parse the reply. For each listed participant, update `profiles` (overall view, max 1200 characters) and add today's entry to `opinion_log` (max 600 characters), in one transaction.
5. In groups, post `סיכום יומי:` followed by the summary. In direct chats nothing is posted.
6. If anything fails, the error is logged and the chat is skipped until tomorrow (no retry loop).

If the bridge was down at 22:00 but starts before midnight, the job catches up. Once a day it also deletes messages older than `RETAIN_DAYS` (365). Profiles and opinion history are not pruned.

## 9. Data stored

| Table | Contents |
|---|---|
| `messages` | chat, message id, unix time, sender name, sender id, text |
| `profiles` | per chat and person: name, current notes, last update |
| `opinion_log` | per chat and person: date and a short description of what they said or changed |
| `meta` | last summary time and day per chat, last prune day, import flag |

On the first start, old `history/*.json` files from the previous version are imported once.

## 10. Connection handling

- First link uses a pairing code printed in the log (no QR).
- Disconnect with reason "logged out": stop and ask for a new pairing.
- Disconnect with code 440 (connection replaced): do not reconnect, to avoid a loop with a second bridge.
- Any other disconnect: reconnect after 3 seconds.
- History sync batches are ignored; only live messages are processed.

## 11. Configuration

| Variable | Default | Meaning |
|---|---|---|
| `OWNER_PHONE` | empty | Owner's number, digits only (set in `ecosystem.config.js`) |
| `BOT_PHONE` | empty | The bot's own number, digits only (set in `ecosystem.config.js`) |
| `OWNER_LIDS` | empty | Owner's LID ids, comma separated |
| `DIRECT_ALLOW` | empty | Extra people allowed to chat directly (phones or LIDs) |
| `SUMMARY_HOUR` | 22 | Local hour for the nightly job |
| `TZ_NAME` | `Asia/Jerusalem` | Timezone |
| `RECENT_MESSAGES` | 0 | Number of latest messages pasted into each prompt |
| `BOT_API_TOKEN` | empty | Enables the search API when set |
| `API_PORT` | 3001 | Search API port |
| `BIND_HOST` | `0.0.0.0` | Address the search API listens on |

Fixed values (trigger word, bot number, n8n URL, limits) are in `src/config.js`.

## 12. Known limitations and risks

- The nightly job processes every stored chat, including direct chats of people who are not on `DIRECT_ALLOW`. Their messages are stored and sent to OpenAI for profiling even though the bot never answers them.
- Only text is stored. Photos, voice notes and stickers are ignored.
- Search is keyword matching; Hebrew prefixes and word forms can cause misses.
- n8n's Simple Memory is in RAM and resets when n8n restarts. Profiles and messages in SQLite persist.
- Opinion profiles are the model's interpretation and can be wrong or biased by a few messages. People in the chats are not told they are being profiled.
- Anyone who controls the owner's WhatsApp account or the Pi's `auth_info` folder can run commands on the Pi.
- The search API listens on all interfaces by default so Docker can reach it; the token is the only protection. Restrict `BIND_HOST` or the firewall where possible.
- Automating WhatsApp with an unofficial library breaches WhatsApp's terms and the number can be banned.
- `better-sqlite3` must stay on version 11 while the Pi runs Node 20.
