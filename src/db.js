const Database = require('better-sqlite3');
const fs = require('node:fs');
const path = require('node:path');
const { DB_FILE, OLD_HISTORY_DIR } = require('./config');
const { indexText } = require('./hebrew');

const db = new Database(DB_FILE);
db.pragma('journal_mode = WAL');
db.pragma('cache_size = -4000');          // about 4 MB of page cache
db.pragma('synchronous = NORMAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS messages (
    chat      TEXT NOT NULL,
    id        TEXT NOT NULL,
    time      INTEGER NOT NULL,
    sender    TEXT NOT NULL,
    sender_id TEXT NOT NULL,
    text      TEXT NOT NULL,
    PRIMARY KEY (chat, id)
  );
  CREATE INDEX IF NOT EXISTS idx_messages_chat_time ON messages (chat, time);

  CREATE TABLE IF NOT EXISTS profiles (
    chat      TEXT NOT NULL,
    person_id TEXT NOT NULL,
    name      TEXT NOT NULL,
    notes     TEXT NOT NULL,
    updated   INTEGER NOT NULL,
    PRIMARY KEY (chat, person_id)
  );

  CREATE TABLE IF NOT EXISTS opinion_log (
    chat      TEXT NOT NULL,
    person_id TEXT NOT NULL,
    day       TEXT NOT NULL,
    summary   TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_opinion_person
    ON opinion_log (chat, person_id, day);

  -- What the bot knows about itself (shared across all chats).
  CREATE TABLE IF NOT EXISTS bot_memory (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    fact    TEXT NOT NULL,
    chat    TEXT,
    created INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  -- Full-text index of messages (see hebrew.js). body = normalized words with
  -- all their prefix-stripped forms; chat/id point back to the messages row.
  CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    body, chat UNINDEXED, id UNINDEXED,
    tokenize = 'unicode61 remove_diacritics 2'
  );

  -- Nicknames / Hebrew spellings of WhatsApp names: "דנה" -> "Dana".
  -- Kept here, not in the code, because they are real people's names.
  CREATE TABLE IF NOT EXISTS name_aliases (
    alias TEXT PRIMARY KEY,
    name  TEXT NOT NULL
  );
`);

// Prepared statements, grouped by purpose.
const q = {
  insertMessage: db.prepare(
    'INSERT OR IGNORE INTO messages (chat,id,time,sender,sender_id,text) VALUES (?,?,?,?,?,?)'
  ),
  recentMessages: db.prepare(
    "SELECT id,time,sender,text FROM messages WHERE chat=? AND id<>? AND sender_id<>'bot' ORDER BY time DESC, rowid DESC LIMIT ?"
  ),
  messagesSince: db.prepare(
    'SELECT time,sender,sender_id,text FROM messages WHERE chat=? AND time>? ORDER BY time DESC, rowid DESC LIMIT ?'
  ),
  countHumanMessagesSince: db.prepare(
    "SELECT COUNT(*) AS n FROM messages WHERE chat=? AND time>? AND sender_id NOT IN ('bot','me')"
  ),
  // The bot's own replies from a time on: shown with the latest messages.
  botMessagesSince: db.prepare(
    "SELECT id,time,sender,sender_id,text FROM messages WHERE chat=? AND sender_id='bot' AND time>=? AND id<>? ORDER BY time, rowid"
  ),
  messageById: db.prepare(
    'SELECT id,time,sender,sender_id,text FROM messages WHERE chat=? AND id=?'
  ),
  // The last message from a person at or before a time (what a bot reply answered).
  humanMessageBefore: db.prepare(
    "SELECT id,time,sender,text FROM messages WHERE chat=? AND sender_id<>'bot' AND time<=? ORDER BY time DESC, rowid DESC LIMIT 1"
  ),
  isBotMessage: db.prepare(
    "SELECT 1 FROM messages WHERE chat=? AND id=? AND sender_id='bot'"
  ),
  allChats: db.prepare('SELECT DISTINCT chat FROM messages'),

  insertBotMemory: db.prepare(
    'INSERT INTO bot_memory (fact,chat,created) VALUES (?,?,?)'
  ),
  hasBotMemory: db.prepare('SELECT 1 FROM bot_memory WHERE fact=?'),
  recentBotMemory: db.prepare(
    'SELECT fact FROM bot_memory ORDER BY id DESC LIMIT ?'
  ),
  countBotMemorySince: db.prepare(
    'SELECT COUNT(*) AS n FROM bot_memory WHERE created>?'
  ),
  pruneMessages: db.prepare('DELETE FROM messages WHERE time<?'),

  recentProfiles: db.prepare(
    'SELECT person_id,name,notes FROM profiles WHERE chat=? ORDER BY updated DESC LIMIT ?'
  ),
  profileOf: db.prepare(
    'SELECT person_id,name,notes FROM profiles WHERE chat=? AND person_id=?'
  ),
  upsertProfile: db.prepare(
    `INSERT INTO profiles (chat,person_id,name,notes,updated) VALUES (?,?,?,?,?)
     ON CONFLICT(chat,person_id) DO UPDATE SET
       name=excluded.name, notes=excluded.notes, updated=excluded.updated`
  ),

  insertOpinion: db.prepare(
    'INSERT INTO opinion_log (chat,person_id,day,summary) VALUES (?,?,?,?)'
  ),
  opinionsOf: db.prepare(
    'SELECT day,summary FROM opinion_log WHERE chat=? AND person_id=? ORDER BY day DESC, rowid DESC LIMIT ?'
  ),

  insertFts: db.prepare('INSERT INTO messages_fts (body,chat,id) VALUES (?,?,?)'),
  // Index rows whose message was deleted (pruned).
  pruneFts: db.prepare(
    `DELETE FROM messages_fts WHERE rowid IN (
       SELECT f.rowid FROM messages_fts f
       LEFT JOIN messages m ON m.chat = f.chat AND m.id = f.id
       WHERE m.id IS NULL)`
  ),

  allAliases: db.prepare('SELECT alias,name FROM name_aliases ORDER BY name, alias'),
  aliasesFor: db.prepare('SELECT name FROM name_aliases WHERE alias=?'),
  upsertAlias: db.prepare(
    'INSERT INTO name_aliases (alias,name) VALUES (?,?) ON CONFLICT(alias) DO UPDATE SET name=excluded.name'
  ),
  deleteAlias: db.prepare('DELETE FROM name_aliases WHERE alias=?'),
  sendersOf: db.prepare(
    "SELECT DISTINCT sender FROM messages WHERE chat=? AND sender_id NOT IN ('bot','me')"
  ),

  getMeta: db.prepare('SELECT value FROM meta WHERE key=?'),
  setMeta: db.prepare(
    'INSERT INTO meta (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'
  )
};

const getMeta = key => q.getMeta.get(key)?.value;
const setMeta = (key, value) => q.setMeta.run(key, String(value));

// One-time import of the old JSON history files (previous bridge version).
function importOldHistory() {
  if (getMeta('imported_old_history')) return;

  if (fs.existsSync(OLD_HISTORY_DIR)) {
    const insertAll = db.transaction(rows => {
      for (const r of rows) {
        q.insertMessage.run(r.chat, r.id, r.time, r.sender, r.senderId, r.text);
      }
    });

    for (const file of fs.readdirSync(OLD_HISTORY_DIR)) {
      if (!file.endsWith('.json')) continue;

      try {
        const chat = Buffer.from(file.slice(0, -5), 'hex').toString();
        const entries = JSON.parse(
          fs.readFileSync(path.join(OLD_HISTORY_DIR, file), 'utf8')
        );

        insertAll(entries.map(entry => ({
          chat,
          id: String(entry.id),
          time: Number(entry.time),
          sender: String(entry.sender),
          senderId: entry.senderId === 'bot' ? 'bot' : String(entry.senderId),
          text: String(entry.text)
        })));
      } catch (error) {
        console.error(`Import failed for ${file}:`, error.message);
      }
    }
  }

  setMeta('imported_old_history', '1');
}

importOldHistory();

// Stores one message and indexes it for search. Returns the insert result
// (changes === 0 means the message was already stored).
const storeMessage = db.transaction((chat, id, time, sender, senderId, text) => {
  const result = q.insertMessage.run(chat, id, time, sender, senderId, text);
  if (result.changes) q.insertFts.run(indexText(text), chat, id);
  return result;
});

// Bump when indexText() changes, so the index is rebuilt on the next start.
const FTS_VERSION = '1';

// (Re)builds the full-text index when it is new, outdated or out of step with messages.
function ensureSearchIndex() {
  const messages = db.prepare('SELECT COUNT(*) AS n FROM messages').get().n;
  const indexed = db.prepare('SELECT COUNT(*) AS n FROM messages_fts').get().n;
  if (getMeta('fts_version') === FTS_VERSION && messages === indexed) return;

  db.transaction(() => {
    db.prepare('DELETE FROM messages_fts').run();
    for (const row of db.prepare('SELECT chat,id,text FROM messages').all()) {
      q.insertFts.run(indexText(row.text), row.chat, row.id);
    }
    setMeta('fts_version', FTS_VERSION);
  })();
  console.log(`Search index built: ${messages} messages`);
}

ensureSearchIndex();

function closeDb() {
  try { db.close(); } catch { /* already closed */ }
}

module.exports = { db, q, getMeta, setMeta, closeDb, storeMessage };
