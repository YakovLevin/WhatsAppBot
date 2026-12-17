// All settings in one place. Everything can be overridden with environment variables.

function idSet(value) {
  return new Set(
    String(value || '').split(',').map(item => item.trim()).filter(Boolean)
  );
}

const path = require('node:path');
const ROOT = path.join(__dirname, '..');

const OWNER_PHONE = process.env.OWNER_PHONE || '';   // set in ecosystem.config.js (not in git)

module.exports = {
  // Identity
  BOT_PHONE: process.env.BOT_PHONE || '',   // the bot's own number (pairing), set in ecosystem.config.js
  TRIGGER: 'סרגיי',                        // word that wakes the bot in groups
  N8N_URL: 'http://localhost:5678/webhook/whatsup',

  // Who may talk to the bot / run commands
  OWNER_PHONE,                             // digits only, country code, no + or 0
  OWNER_LIDS: idSet(process.env.OWNER_LIDS),
  DIRECT_ALLOW: idSet(process.env.DIRECT_ALLOW),
  COMMANDS_ENABLED: /^\d{8,15}$/.test(OWNER_PHONE),

  // Terminal commands
  COMMAND_PREFIX: '$',
  COMMAND_TIMEOUT_MS: 10000,
  COMMAND_MAX_BUFFER: 1024 * 1024,
  REPLY_CHUNK_SIZE: 3000,
  REPLY_MAX_CHUNKS: 3,

  // Storage
  AUTH_DIR: path.join(ROOT, 'auth_info'),
  OLD_HISTORY_DIR: path.join(ROOT, 'history'),
  DB_FILE: path.join(ROOT, 'bot.db'),
  RETAIN_DAYS: 365,
  MAX_MESSAGE_CHARACTERS: 4000,

  // Prompt building
  RECENT_MESSAGES: Number(process.env.RECENT_MESSAGES || 40),
  AUTO_SEARCH_RESULTS: 12,                 // history matches added to each prompt (recall)
  PROFILES_IN_PROMPT: 12,
  OPINION_ENTRIES_PER_PERSON: 3,

  // The bot's memory about itself
  SELF_MEMORY_IN_PROMPT: 40,               // newest facts shown in every prompt
  SELF_MEMORY_MAX_CHARACTERS: 300,         // per fact
  SELF_MEMORY_MAX_PER_DAY: 30,             // guards against spam / runaway saving

  // Nightly summary
  SUMMARY_HOUR: Number(process.env.SUMMARY_HOUR || 22),
  TIMEZONE: process.env.TZ_NAME || 'Asia/Jerusalem',
  POST_SUMMARY_IN_GROUPS: true,
  MIN_MESSAGES_FOR_SUMMARY: 3,
  SUMMARY_MAX_MESSAGES: 400,
  SUMMARY_MAX_CHARACTERS: 14000,

  // Search API (used by the n8n agent tool)
  API_PORT: Number(process.env.API_PORT || 3001),
  BIND_HOST: process.env.BIND_HOST || '0.0.0.0',
  API_TOKEN: process.env.BOT_API_TOKEN || '',
  DEFAULT_SEARCH_RESULTS: 15,
  MAX_SEARCH_RESULTS: 150,
  SEARCH_TEXT_CHARACTERS: 400
};
