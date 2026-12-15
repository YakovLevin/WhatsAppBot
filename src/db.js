const Database = require('better-sqlite3');
const fs = require('node:fs');
const path = require('node:path');
const { DB_FILE, OLD_HISTORY_DIR } = require('./config');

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

  CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

// Prepared statements, grouped by purpose.
const q = {
  insertMessage: db.prepare(
    'INSERT OR IGNORE INTO messages (chat,id,time,sender,sender_id,text) VALUES (?,?,?,?,?,?)'
  ),
  recentMessages: db.prepare(
    'SELECT time,sender,text FROM messages WHERE chat=? AND id<>? ORDER BY time DESC, rowid DESC LIMIT ?'
  ),
  messagesSince: db.prepare(
    'SELECT time,sender,sender_id,text FROM messages WHERE chat=? AND time>? ORDER BY time DESC, rowid DESC LIMIT ?'
  ),
  countHumanMessagesSince: db.prepare(
    "SELECT COUNT(*) AS n FROM messages WHERE chat=? AND time>? AND sender_id NOT IN ('bot','me')"
  ),
  allChats: db.prepare('SELECT DISTINCT chat FROM messages'),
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

function closeDb() {
  try { db.close(); } catch { /* already closed */ }
}

module.exports = { db, q, getMeta, setMeta, closeDb };
