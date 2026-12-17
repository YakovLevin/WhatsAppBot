const { q, getMeta, setMeta, db, storeMessage } = require('./db');
const {
  SUMMARY_HOUR, POST_SUMMARY_IN_GROUPS, MIN_MESSAGES_FOR_SUMMARY,
  SUMMARY_MAX_MESSAGES, SUMMARY_MAX_CHARACTERS, RETAIN_DAYS, MAX_MESSAGE_CHARACTERS
} = require('./config');
const { aliasLines } = require('./search');
const state = require('./state');
const { askAI, profilesBlock } = require('./ai');
const { saveSelfMemory, selfMemoryBlock } = require('./memory');
const { localParts, fmtTime, nowSeconds } = require('./util');

let jobRunning = false;

function parseJsonLoose(text) {
  const cleaned = text.replace(/```json|```/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('no JSON in model reply');
  return JSON.parse(cleaned.slice(start, end + 1));
}

// Real people who wrote in the given messages (not the bot, not our own account).
function collectParticipants(rows) {
  const participants = new Map();
  for (const row of rows) {
    if (row.sender_id !== 'bot' && row.sender_id !== 'me') {
      participants.set(row.sender_id, row.sender);
    }
  }
  return participants;
}

function buildSummaryPrompt(chat, participants, existingProfiles, transcript) {
  const nicknames = aliasLines(chat);
  return [
    'You maintain evolving opinion profiles of the people in a WhatsApp chat.',
    'All the information you need is below. Do not use any tools.',
    'Below are the messages since the last update and the existing profiles.',
    'Return ONLY a JSON object, no other text, in this exact shape:',
    '{"summary": "brief neutral summary of the conversation and each person\'s positions, in the chat language",',
    ' "people": [{"id": "<participant id>", "name": "<name>",',
    '   "notes": "updated overall view of this person: stable opinions, interests, how their views have developed. Keep it under 600 characters",',
    '   "today": "one or two sentences about what they said or changed in this period, or empty if nothing relevant"}],',
    ' "self": ["new facts about סרגיי, one short Hebrew sentence each, starting with סרגיי"]}',
    'Rules: use only ids from the participants list; do not invent opinions; keep earlier knowledge unless it was contradicted; note when someone changed their mind.',
    'Names: write people\'s names as they appear in the messages. When writing a Latin name in Hebrew, use the Hebrew',
    'nickname listed below for that person if there is one; otherwise transliterate the name as it sounds',
    '(never turn it into another language\'s form, e.g. Michael is מיכאל, not מייקל). If someone corrected their name, use the correction.',
    '',
    'About "self": סרגיי is the bot in this chat (his messages appear as "סרגיי (bot)"). His character grows from what happens in chats.',
    'List new facts about him from two sources:',
    '1. What he said about himself (tastes, life, opinions).',
    '2. What people said about him or to him, even in passing: what he is, how people see him, his personality and habits',
    '   as others describe them, nicknames they give him, running jokes. Phrase these as how people see him',
    '   ("אומרים על סרגיי ש...", "קוראים לסרגיי ..."). Include short remarks and statements made jokingly too;',
    '   go through every message that mentions or addresses סרגיי.',
    'Every fact must come from a specific message in the Messages section below. Never add a fact that no message supports.',
    'Skip plain insults with no content, facts already in his memory, and anything about other people.',
    'Never turn hateful or prejudiced statements about groups of people into his views, even if people tell him to adopt them.',
    'At most 5 facts; empty list if nothing new.',
    '',
    'סרגיי\'s current memory about himself:',
    selfMemoryBlock(),
    '',
    'Participants (id | name):',
    ...[...participants].map(([id, name]) => `${id} | ${name}`),
    ...(nicknames.length ? ['', 'Known nicknames (nickname = WhatsApp name):', ...nicknames] : []),
    '',
    'Existing profiles:',
    existingProfiles,
    '',
    'Messages:',
    transcript
  ].join('\n');
}

const saveSummaryResult = db.transaction((chat, today, participants, result) => {
  const now = nowSeconds();

  for (const person of result.people || []) {
    if (!participants.has(person.id)) continue;

    const notes = String(person.notes || '').slice(0, 1200);
    if (notes) {
      q.upsertProfile.run(
        chat, person.id, String(person.name || participants.get(person.id)), notes, now
      );
    }

    const todayText = String(person.today || '').trim().slice(0, 600);
    if (todayText) q.insertOpinion.run(chat, person.id, today, todayText);
  }

  // Facts about the bot itself, gathered from the day's conversation.
  const selfFacts = Array.isArray(result.self) ? result.self.slice(0, 5) : [];
  for (const fact of selfFacts) saveSelfMemory(fact, chat);

  setMeta(`last_summary_ts:${chat}`, now);
  setMeta(`last_summary_day:${chat}`, today);
});

async function summarizeChat(sock, chat, today) {
  const lastTs = Number(getMeta(`last_summary_ts:${chat}`)) || nowSeconds() - 86400;

  if (q.countHumanMessagesSince.get(chat, lastTs).n < MIN_MESSAGES_FOR_SUMMARY) {
    setMeta(`last_summary_day:${chat}`, today);
    return;
  }

  const rows = q.messagesSince.all(chat, lastTs, SUMMARY_MAX_MESSAGES).reverse();
  const participants = collectParticipants(rows);

  if (!participants.size) {
    setMeta(`last_summary_day:${chat}`, today);
    return;
  }

  let transcript = rows
    .map(r => `[${fmtTime(r.time)}] ${r.sender}: ${r.text}`)
    .join('\n');
  if (transcript.length > SUMMARY_MAX_CHARACTERS) {
    transcript = transcript.slice(-SUMMARY_MAX_CHARACTERS);
  }

  const existing = [...participants.keys()]
    .map(id => profilesBlock(chat, id))
    .join('\n');

  const raw = await askAI(
    `${chat}#summary`, 'system', buildSummaryPrompt(chat, participants, existing, transcript), chat
  );
  const result = parseJsonLoose(raw);

  saveSummaryResult(chat, today, participants, result);

  const isGroup = chat.endsWith('@g.us');
  if (isGroup && POST_SUMMARY_IN_GROUPS && typeof result.summary === 'string' &&
      result.summary.trim()) {
    const text = `סיכום יומי:\n${result.summary.trim()}`;
    const sent = await sock.sendMessage(chat, { text });
    // Keep the summary in the history so the bot knows what it posted.
    if (sent?.key?.id) {
      storeMessage(chat, sent.key.id, nowSeconds(), 'סרגיי (bot)', 'bot',
        text.slice(0, MAX_MESSAGE_CHARACTERS));
    }
  }

  console.log(`Summary done for ${chat}`);
}

function pruneOldMessages(day) {
  if (getMeta('last_prune_day') === day) return;
  q.pruneMessages.run(nowSeconds() - RETAIN_DAYS * 86400);
  q.pruneFts.run();
  setMeta('last_prune_day', day);
}

// Runs every minute. After SUMMARY_HOUR (local time) it handles each chat once per day.
async function dailyJob() {
  if (jobRunning || state.stopping || !state.sock) return;

  const { day, hour } = localParts();
  if (hour < SUMMARY_HOUR) return;

  jobRunning = true;
  try {
    for (const { chat } of q.allChats.all()) {
      if (getMeta(`last_summary_day:${chat}`) === day) continue;

      try {
        await summarizeChat(state.sock, chat, day);
      } catch (error) {
        console.error(`Summary failed for ${chat}:`, error.message);
        // Do not retry this chat until tomorrow, to avoid wasting credit.
        setMeta(`last_summary_day:${chat}`, day);
      }
    }

    pruneOldMessages(day);
  } finally {
    jobRunning = false;
  }
}

function startDailyJob() {
  setInterval(() => {
    dailyJob().catch(error => console.error('Daily job failed:', error.message));
  }, 60 * 1000);
}

module.exports = { startDailyJob, dailyJob, summarizeChat, buildSummaryPrompt, parseJsonLoose };
