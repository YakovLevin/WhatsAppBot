const http = require('node:http');
const crypto = require('node:crypto');
const { db } = require('./db');
const {
  API_PORT, BIND_HOST, API_TOKEN,
  DEFAULT_SEARCH_RESULTS, MAX_SEARCH_RESULTS, SEARCH_TEXT_CHARACTERS
} = require('./config');
const { fmtTime, nowSeconds } = require('./util');

let server = null;

// Escape LIKE wildcards so "100%" searches for the literal text.
function likePattern(text) {
  return '%' + String(text).replace(/[\\%_]/g, '\\$&') + '%';
}

function extractKeywords(query) {
  return String(query)
    .split(/\s+/)
    .map(word => word.trim())
    .filter(word => word.length >= 2)
    .slice(0, 8);
}

// Messages of ONE chat. Any keyword may match; more matches rank higher.
// No keywords = the latest messages.
function searchMessages(chat, { query = '', person = '', hours = 0, limit = DEFAULT_SEARCH_RESULTS }) {
  const max = Math.min(
    Math.max(parseInt(limit, 10) || DEFAULT_SEARCH_RESULTS, 1),
    MAX_SEARCH_RESULTS
  );
  const words = extractKeywords(query);

  const where = ['chat = ?'];
  const whereParams = [chat];

  if (String(person).trim()) {
    where.push("sender LIKE ? ESCAPE '\\'");
    whereParams.push(likePattern(String(person).trim()));
  }

  const hoursBack = Number(hours);
  if (hoursBack > 0) {
    where.push('time >= ?');
    whereParams.push(nowSeconds() - hoursBack * 3600);
  }

  let score = '0';
  const scoreParams = [];

  if (words.length) {
    score = words.map(() => "(text LIKE ? ESCAPE '\\')").join(' + ');
    words.forEach(word => scoreParams.push(likePattern(word)));

    where.push('(' + words.map(() => "text LIKE ? ESCAPE '\\'").join(' OR ') + ')');
    words.forEach(word => whereParams.push(likePattern(word)));
  }

  const sql =
    `SELECT time, sender, text, ${score} AS score FROM messages ` +
    `WHERE ${where.join(' AND ')} ORDER BY score DESC, time DESC LIMIT ?`;

  const rows = db.prepare(sql).all(...scoreParams, ...whereParams, max);
  return rows.sort((a, b) => a.time - b.time);
}

function formatSearchResults(rows) {
  if (!rows.length) return 'No matching messages found in this chat.';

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

    if (req.method !== 'GET' || url.pathname !== '/search') return respond(404, 'not found');
    if (!tokenIsValid(req.headers['x-bot-token'])) return respond(401, 'unauthorized');

    const chat = url.searchParams.get('chat');
    if (!chat) return respond(400, 'missing chat');

    const rows = searchMessages(chat, {
      query: url.searchParams.get('q') || '',
      person: url.searchParams.get('person') || '',
      hours: url.searchParams.get('hours') || 0,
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

module.exports = { startApi, stopApi, searchMessages, formatSearchResults };
