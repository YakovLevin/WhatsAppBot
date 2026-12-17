const http = require('node:http');
const crypto = require('node:crypto');
const { db, q } = require('./db');
const {
  API_PORT, BIND_HOST, API_TOKEN, TRIGGER,
  DEFAULT_SEARCH_RESULTS, MAX_SEARCH_RESULTS, SEARCH_TEXT_CHARACTERS
} = require('./config');
const { fmtTime, nowSeconds, localToSeconds } = require('./util');
const { saveSelfMemory } = require('./memory');
const { normalize, words: splitWords, stripLevels, wordQuery } = require('./hebrew');

let server = null;

// Escape LIKE wildcards so "100%" searches for the literal text.
function likePattern(text) {
  return '%' + String(text).replace(/[\\%_]/g, '\\$&') + '%';
}

function extractKeywords(query) {
  return splitWords(query).filter(word => word.length >= 2).slice(0, 8);
}

// WhatsApp sender names (as stored in THIS chat) that a word refers to:
// a nickname from name_aliases ("דנה" -> "Dana", also "לדנה"), or the sender's
// own name / first name ("tal", "dana").
function resolvePeople(chat, word) {
  const plain = normalize(word).trim();
  // Every form left after removing up to 3 prefix letters, down to 2 letters:
  // "וכשטל" -> "כשטל", "שטל", "טל"; "שדנה" -> "דנה". (stripLevels stops at 3
  // letters, which is right for topic words but misses short names like "טל".)
  const forms = [plain];
  for (let w = plain, i = 0; i < 3 && w.length > 2 && /^[והשבלמכ]/.test(w); i++) {
    w = w.slice(1);
    forms.push(w);
  }
  const senders = q.sendersOf.all(chat).map(r => r.sender);
  const found = new Set();

  for (const form of forms) {
    for (const { name } of q.aliasesFor.all(form)) {
      for (const sender of senders) {
        if (normalize(sender) === normalize(name)) found.add(sender);
      }
    }
  }
  for (const sender of senders) {
    const full = normalize(sender);
    if (full === forms[0] || full.split(/\s+/)[0] === forms[0]) found.add(sender);
  }
  return [...found];
}

// Nicknames that apply to people in this chat, for the prompt: "דנה = Dana".
function aliasLines(chat) {
  const senders = new Map(q.sendersOf.all(chat).map(r => [normalize(r.sender), r.sender]));
  const byName = new Map();
  for (const { alias, name } of q.allAliases.all()) {
    const sender = senders.get(normalize(name));
    if (!sender) continue;
    if (!byName.has(sender)) byName.set(sender, []);
    byName.get(sender).push(alias);
  }
  return [...byName].map(([sender, aliases]) => `${aliases.join(' / ')} = ${sender}`);
}

const placeholders = list => list.map(() => '?').join(',');

// True when a person filter means the bot itself ("סרגיי", "סרגיי (bot)", "bot").
function isBotName(person) {
  const p = normalize(person).trim();
  if (!p) return false;
  return p === 'bot' || p === 'me' || stripLevels(p.split(/\s+/)[0]).includes(normalize(TRIGGER));
}

// Old substring search: the fallback when the full-text search finds nothing.
// byTime: an ORDER BY on time instead of "most keywords matched first".
function likeSearch(base, words, max, byTime = null) {
  const where = [...base.where, '(' + words.map(() => "m.text LIKE ? ESCAPE '\\'").join(' OR ') + ')'];
  const params = [...base.params, ...words.map(likePattern)];

  if (byTime) {
    return db.prepare(
      `SELECT m.id, m.time, m.sender, m.text FROM messages m WHERE ${where.join(' AND ')} ` +
      `ORDER BY ${byTime} LIMIT ?`
    ).all(...params, max);
  }

  const score = words.map(() => "(m.text LIKE ? ESCAPE '\\')").join(' + ');
  return db.prepare(
    `SELECT m.id, m.time, m.sender, m.text FROM messages m WHERE ${where.join(' AND ')} ` +
    `ORDER BY ${score} DESC, m.time DESC LIMIT ?`
  ).all(...params, ...words.map(likePattern), max);
}

// Messages of ONE chat.
// - Keywords: full-text search over all Hebrew word forms.
//   A keyword that names a participant ("דנה") also matches that person's own messages.
// - person: only messages from that person (nicknames resolved).
// - from / to: local dates "YYYY-MM-DD" (or "YYYY-MM-DD HH:MM"); hours: only the last N hours.
// - order: which matches to take when there are more than `limit`:
//   "relevance" (best matches, the default with keywords), "newest" (the default
//   without keywords) or "oldest" (e.g. the first message, or someone's first message).
// The bot's own replies are left out: fed back to the model they made it repeat
// its earlier mistakes instead of reading what people actually wrote.
function searchMessages(chat, {
  query = '', person = '', hours = 0, from = '', to = '', order = '',
  limit = DEFAULT_SEARCH_RESULTS, exclude = []
}) {
  const max = Math.min(
    Math.max(parseInt(limit, 10) || DEFAULT_SEARCH_RESULTS, 1),
    MAX_SEARCH_RESULTS
  );
  const words = extractKeywords(query);
  const sort = ['oldest', 'newest', 'relevance'].includes(String(order).trim().toLowerCase())
    ? String(order).trim().toLowerCase()
    : (words.length ? 'relevance' : 'newest');
  const byTime = sort === 'oldest' ? 'm.time ASC, m.rowid ASC' : 'm.time DESC, m.rowid DESC';

  const base = { where: ['m.chat = ?', "m.sender_id <> 'bot'"], params: [chat] };

  // Message ids to leave out (e.g. ones already shown in the prompt).
  const skip = [...exclude].filter(Boolean);
  if (skip.length) {
    base.where.push(`m.id NOT IN (${placeholders(skip)})`);
    base.params.push(...skip);
  }

  const personText = String(person || '').trim();
  if (personText) {
    const names = resolvePeople(chat, personText);
    base.where.push(
      '(' + (names.length ? `m.sender IN (${placeholders(names)}) OR ` : '') +
      "m.sender LIKE ? ESCAPE '\\')"
    );
    base.params.push(...names, likePattern(personText));
  }

  const hoursBack = Number(hours);
  if (hoursBack > 0) {
    base.where.push('m.time >= ?');
    base.params.push(nowSeconds() - hoursBack * 3600);
  }

  const fromTime = localToSeconds(from);
  if (fromTime !== null) {
    base.where.push('m.time >= ?');
    base.params.push(fromTime);
  }
  const toTime = localToSeconds(to, true);
  if (toTime !== null) {
    base.where.push('m.time <= ?');
    base.params.push(toTime);
  }

  let rows;

  if (!words.length) {
    rows = db.prepare(
      `SELECT m.id, m.time, m.sender, m.text FROM messages m WHERE ${base.where.join(' AND ')} ` +
      `ORDER BY ${byTime} LIMIT ?`
    ).all(...base.params, max);
  } else {
    // People named in the keywords: their messages count as matches too, and
    // their WhatsApp name is searched in the text ("Dana" as well as "דנה").
    const people = [...new Set(words.flatMap(word => resolvePeople(chat, word)))];
    const terms = [...words, ...people.flatMap(name => splitWords(name))];
    const match = [...new Set(terms)].map(wordQuery).join(' OR ');

    const bySender = people.length ? `m.sender IN (${placeholders(people)})` : '0';
    // Only names asked for ("דנה"): that person's own messages come before
    // messages that merely mention them. With other keywords, topic matches count as much.
    const onlyNames = words.every(word => resolvePeople(chat, word).length);
    const senderWeight = onlyNames ? 2 : 1;

    const relevance = sort === 'relevance';
    const orderBy = relevance
      ? `(h.id IS NOT NULL) + ${senderWeight} * (${bySender}) DESC, COALESCE(h.rank, 0), m.time DESC`
      : byTime;

    rows = db.prepare(
      `WITH hits AS (
         SELECT chat, id, bm25(messages_fts) AS rank FROM messages_fts
         WHERE messages_fts MATCH ? AND chat = ?
       )
       SELECT m.id, m.time, m.sender, m.text FROM messages m
       LEFT JOIN hits h ON h.chat = m.chat AND h.id = m.id
       WHERE ${base.where.join(' AND ')} AND (h.id IS NOT NULL OR ${bySender})
       ORDER BY ${orderBy}
       LIMIT ?`
    ).all(match, chat, ...base.params, ...people, ...(relevance ? people : []), max);

    if (!rows.length) rows = likeSearch(base, words, max, relevance ? null : byTime);
  }

  return rows.sort((a, b) => a.time - b.time);
}

function formatSearchResults(rows) {
  if (!rows.length) {
    return 'No matching messages found in this chat. Try one shorter keyword, ' +
      'or empty keywords to read the latest messages.';
  }

  return rows
    .map(r => `[${fmtTime(r.time)}] ${r.sender}: ${r.text.slice(0, SEARCH_TEXT_CHARACTERS)}`)
    .join('\n');
}

function tokenIsValid(provided) {
  const a = Buffer.from(String(provided || ''));
  const b = Buffer.from(API_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function handleRequest(req, res) {
  const respond = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(body);
  };

  try {
    const url = new URL(req.url, 'http://localhost');

    const isSearch = req.method === 'GET' && url.pathname === '/search';
    const isMemory = req.method === 'POST' && url.pathname === '/memory';

    if (!isSearch && !isMemory) return respond(404, 'not found');
    if (!tokenIsValid(req.headers['x-bot-token'])) return respond(401, 'unauthorized');

    const chat = url.searchParams.get('chat');
    if (!chat) return respond(400, 'missing chat');

    // POST /memory?chat=..&fact=..  (the agent's save_self_memory tool)
    if (isMemory) {
      req.resume();   // body is not used; parameters come in the query string
      return respond(200, saveSelfMemory(url.searchParams.get('fact'), chat));
    }

    // The bot's own replies are never searchable: say so, so the agent can correct
    // its search instead of concluding that nothing was found.
    const person = url.searchParams.get('person') || '';
    if (isBotName(person)) {
      console.log(`Search API: asked for the bot's own messages in ${chat}`);
      return respond(200,
        `The search covers only messages written by the people in this chat, never your own (${TRIGGER}'s) replies. ` +
        'If the question is about messages you saw or received, search again with person empty ' +
        '(for example order "oldest" for the first message you saw since joining).');
    }

    const rows = searchMessages(chat, {
      query: url.searchParams.get('q') || '',
      person,
      hours: url.searchParams.get('hours') || 0,
      from: url.searchParams.get('from') || '',
      to: url.searchParams.get('to') || '',
      order: url.searchParams.get('order') || '',
      limit: url.searchParams.get('limit') || DEFAULT_SEARCH_RESULTS
    });

    console.log(`Search API: ${rows.length} result(s) for ${chat}`);
    return respond(200, formatSearchResults(rows));
  } catch (error) {
    console.error('Search API failed:', error.message);
    return respond(500, 'search failed');
  }
}

function startApi() {
  if (!API_TOKEN) {
    console.warn('BOT_API_TOKEN not set: chat search API disabled.');
    return;
  }

  server = http.createServer(handleRequest);
  server.on('error', error => console.error('Search API error:', error.message));
  server.listen(API_PORT, BIND_HOST, () => {
    console.log(`Search API listening on ${BIND_HOST}:${API_PORT}`);
  });
}

function stopApi() {
  try { server?.close(); } catch { /* not running */ }
}

module.exports = { startApi, stopApi, searchMessages, formatSearchResults, resolvePeople, aliasLines };
