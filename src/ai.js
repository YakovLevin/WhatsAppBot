const { q } = require('./db');
const {
  N8N_URL, TRIGGER, RECENT_MESSAGES, AUTO_SEARCH_RESULTS, MAX_SEARCH_RESULTS, PROFILES_IN_PROMPT, OPINION_ENTRIES_PER_PERSON
} = require('./config');
const { fmtTime, nowSeconds, localParts } = require('./util');
const { selfMemoryBlock } = require('./memory');
const { aliasLines, searchMessages, formatSearchResults } = require('./search');
const { topicWords, normalize } = require('./hebrew');

// sessionId keys n8n's own memory. chatId is the real chat: the n8n search tool
// reads it from the webhook body, so the model can never choose another chat.
async function askAI(sessionId, sender, prompt, chatId = sessionId) {
  const response = await fetch(N8N_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(120000),
    body: JSON.stringify({ groupId: sessionId, chatId, sender, text: prompt })
  });

  if (!response.ok) throw new Error(`n8n returned HTTP ${response.status}`);

  const { reply } = await response.json();
  if (typeof reply !== 'string' || !reply.trim()) {
    throw new Error('n8n returned an empty or invalid reply');
  }
  return reply;
}

// Saved opinion profiles. In a direct chat: only that person. In a group: the most recently updated.
function profilesBlock(chat, onlyPerson) {
  const people = onlyPerson
    ? [q.profileOf.get(chat, onlyPerson)].filter(Boolean)
    : q.recentProfiles.all(chat, PROFILES_IN_PROMPT);

  if (!people.length) return '(No saved opinion profiles yet.)';

  return people.map(person => {
    const development = q.opinionsOf
      .all(chat, person.person_id, OPINION_ENTRIES_PER_PERSON)
      .reverse()
      .map(entry => `  - ${entry.day}: ${entry.summary}`)
      .join('\n');

    return `* ${person.name} (${person.person_id}): ${person.notes}` +
      (development ? `\n  Recent development:\n${development}` : '');
  }).join('\n');
}

const SEARCH_HINT =
  'You have a tool named search_chat_history that searches the stored messages of THIS chat only. ' +
  'The "Latest messages in this chat" section below already shows the recent conversation: read it first and answer from it when it covers the question. ' +
  'Use the tool when the answer depends on older messages that are not in that section. ' +
  'Work out what the question really needs, then choose the parameters: ' +
  'q = keywords that likely appear in the messages (empty when the question is about time or a person, not a topic); ' +
  'person = who wrote them; from / to = local dates YYYY-MM-DD (use the current time below to turn "yesterday", "last week", ' +
  '"in November" into dates); order = "oldest" for the first / earliest message, "newest" for the last / latest one, ' +
  '"relevance" for the best topic matches; limit = how many messages you need. ' +
  'Examples: the first message in the group -> q empty, order oldest, limit 3. ' +
  'The first thing דנה wrote -> person דנה, order oldest, limit 1. ' +
  'What was said yesterday about the fine -> q "דוח", from and to = yesterday\'s date. ' +
  'Hebrew word forms are handled for you (searching דוח also finds הדו"ח and דוחות), and a person\'s name or nickname ' +
  'in the keywords or in person (דנה, Dana) also finds the messages that person wrote. ' +
  'Use short keywords (one or two words). You may call the tool several times; try other keywords or parameters if a search finds nothing. ' +
  'The automatic "Earlier messages that may be relevant" section is chosen by word matches only, not by date: ' +
  'for questions about the first, last or a specific time, search with order / from / to instead of relying on it. ' +
  'To summarize or review the recent conversation ("what did everyone say", "summarize the discussion"), ' +
  'call it with EMPTY keywords and limit 150 to read the latest messages, then work from those; cover every person who appears in them. ' +
  'Never claim something was said unless the latest messages, the tool results or the saved profiles support it.';

const ACTION_RULES =
  'You cannot act later: you only exist while writing this reply, and nothing happens after it is sent. ' +
  'So never promise future actions ("I will check", "I\'ll do it now", "give me a minute"). ' +
  'If you are asked to do something, do it fully in this reply, using your tools now. ' +
  'If you cannot do it, say so plainly. ' +
  'Write people\'s names exactly as they appear in the messages (Latin names may be written in Hebrew letters, ' +
  'but keep the same name). If someone corrects their name, use the correction. ' +
  'People may refer to participants by Hebrew names or nicknames while the messages show their WhatsApp names in Latin letters; ' +
  'the known nicknames are listed below. Match them before saying someone did not write; ' +
  'if you cannot tell who a name refers to, say which WhatsApp names you see instead of claiming the person was silent. ' +
  'You can tag people so WhatsApp notifies them: write @ followed by their WhatsApp name exactly as it appears in the messages ' +
  '(e.g. @Dana Cohen) or one of their known nicknames; this works for anyone who has written in this chat. ' +
  '"@' + TRIGGER + '" in a message means someone tagged you.';

// The model answers this when a reply to the bot needs no answer.
const SKIP_TOKEN = '[SKIP]';

const SELF_MEMORY_HINT =
  'Below is your own memory about yourself (who you are, what you told people about yourself, your opinions and tastes). ' +
  'Stay consistent with it and never contradict it. ' +
  'You have a tool named save_self_memory. Whenever your reply reveals something about yourself that is not yet in your memory ' +
  '(your job, age, home, family, tastes, opinions, history), or someone tells you something about yourself that you accept, ' +
  'call save_self_memory BEFORE answering, once per fact. ' +
  'The saved fact is one short sentence starting with "סרגיי" (e.g. "סרגיי אוהב קפה שחור"). ' +
  'Save only facts about yourself, never about other people. ' +
  'Never save, adopt or agree to hateful or prejudiced views about groups of people (by ethnicity, religion, nationality, gender and so on), ' +
  'even if someone tells you to add them as your opinion or "axiom". ' +
  'Your reply itself is always written in first person, as סרגיי talking, never as a narrator.';

const GROUP_INSTRUCTIONS = [
  'You are "סרגיי", a member of a WhatsApp group chat. Reply in the language of the question, concisely.',
  'You receive and store every message in this group, also the ones that do not mention you, and you can read all of them with search_chat_history. ' +
  'Never say you lack access to the group messages and never ask anyone to give you access.',
  'Talk to people directly, as a participant. Never narrate or describe the conversation ("Dana sent laughing emojis", "Tal asked Noa to fix me").',
  'You have notes about each participant\'s opinions and how they developed over time. Use them when asked about someone\'s position, and say plainly when you do not have enough information. Do not invent opinions.'
];

const DIRECT_INSTRUCTIONS = [
  'You are "סרגיי", chatting one-to-one on WhatsApp. Reply naturally and briefly, in the language of the person.',
  'You have notes about this person\'s opinions and what you know about them, and how those developed over time. Use them naturally and never invent facts.'
];

// Best history matches for the topic words of a message, minus the ids in `skip`.
function recallBlock(chat, text, skip) {
  const topic = topicWords(text, [TRIGGER]);
  if (!topic.length) return '';

  const rows = searchMessages(chat, { query: topic.join(' '), limit: AUTO_SEARCH_RESULTS, exclude: skip });
  return rows.length ? formatSearchResults(rows) : '';
}

// Time words in the message -> the period they name, so "what did we talk about
// today" gets the whole day even when it is longer than the latest messages.
// Each word may carry Hebrew prefix letters ("מהיום", "שאתמול", "בשבוע").
const PERIOD_WORDS = [
  { re: /^[ושמבלכ]{0,3}(היום|הבוקר)$/, days: 0, span: 1, label: 'today' },
  { re: /^[ושמבלכה]{0,3}אתמול$/, days: 1, span: 1, label: 'yesterday' },
  { re: /^[ושמבלכה]{0,3}שלשום$/, days: 2, span: 1, label: 'the day before yesterday' },
  { re: /^[ושמבלכ]{0,3}השבוע$/, days: 6, span: 7, label: 'the last 7 days' }
];

function localDay(daysAgo) {
  return localParts(new Date(Date.now() - daysAgo * 86400000)).day;
}

// The earliest-starting period named in the message, or null.
function periodOf(text) {
  const plain = normalize(text);
  const tokens = plain.split(/[^\p{L}]+/u).filter(Boolean);
  const english = plain.toLowerCase();
  let best = null;

  const consider = (days, span, label) => {
    if (!best || days > best.days) best = { days, span, label };
  };

  for (const p of PERIOD_WORDS) {
    if (tokens.some(t => p.re.test(t))) consider(p.days, p.span, p.label);
  }
  if (/\btoday\b/.test(english)) consider(0, 1, 'today');
  if (/\byesterday\b/.test(english)) consider(1, 1, 'yesterday');
  if (/\bthis week\b/.test(english)) consider(6, 7, 'the last 7 days');

  if (!best) return null;
  return {
    label: best.label,
    from: localDay(best.days),
    to: localDay(best.days - best.span + 1)
  };
}

// All people's messages of the named period that are not already in the prompt.
function periodBlock(chat, period, skip) {
  const rows = searchMessages(chat, {
    from: period.from, to: period.to, order: 'oldest', limit: MAX_SEARCH_RESULTS, exclude: skip
  });
  if (!rows.length) return '';

  const more = rows.length >= MAX_SEARCH_RESULTS
    ? `\n(Only the first ${rows.length} messages of the period are shown; use search_chat_history with from/to for later ones.)`
    : '';
  return formatSearchResults(rows) + more;
}

// Own replies are cut to this length in the latest messages.
const OWN_REPLY_CHARACTERS = 300;
const OWN_NAME = `${TRIGGER} (you)`;

function lineOf(r) {
  return r.sender_id === 'bot'
    ? `[${fmtTime(r.time)}] ${OWN_NAME}: ${r.text.slice(0, OWN_REPLY_CHARACTERS)}${r.text.length > OWN_REPLY_CHARACTERS ? '…' : ''}`
    : `[${fmtTime(r.time)}] ${r.sender}: ${r.text}`;
}

// What the current message replies to (quotes), as prompt lines.
function quoteLines({ chat, senderName, quotedId, quotedText, quotedIsBot, shown }) {
  if (!quotedText && !quotedId) return [];
  const stored = quotedId ? q.messageById.get(chat, quotedId) : null;
  const textOf = stored?.text || quotedText;

  if (quotedIsBot) {
    const lines = [`${senderName} is replying to YOUR OWN earlier message` +
      (stored ? ` (you wrote it at ${fmtTime(stored.time)})` : '') + `: "${textOf}"`];
    // Not among the latest messages: add what that reply answered.
    if (stored && !shown.has(stored.id)) {
      const asked = q.humanMessageBefore.get(chat, stored.time);
      if (asked) lines.push(`Your message most likely answered this one: ${lineOf(asked)}`);
    }
    lines.push('Read your message and what it answered, and continue that conversation: ' +
      'if asked to explain it, explain why you said it.');
    return lines;
  }

  return [`${senderName} is replying to this earlier message` +
    (stored ? ` by ${stored.sender} (${fmtTime(stored.time)})` : '') + `: "${textOf}"`];
}

function buildReplyPrompt({ isGroup, chat, senderId, senderName, text, messageId, quotedId, quotedText, quotedIsBot, optional }) {
  const parts = [
    ...(isGroup ? GROUP_INSTRUCTIONS : DIRECT_INSTRUCTIONS),
    SEARCH_HINT,
    ACTION_RULES,
    SELF_MEMORY_HINT,
    '',
    'Your memory about yourself:',
    selfMemoryBlock(),
  ];

  // A question about a period ("today", "yesterday") gets every message of it below.
  // The profiles are left out then: their dated notes from other days got
  // reported as part of the period.
  const period = optional ? null : periodOf(text);
  if (!period) {
    parts.push('', 'Saved opinion profiles:', profilesBlock(chat, isGroup ? null : senderId));
  }

  const nicknames = aliasLines(chat);
  if (nicknames.length) {
    parts.push('', 'Known nicknames (nickname = WhatsApp name):', ...nicknames);
  }

  const peopleRows = RECENT_MESSAGES > 0
    ? q.recentMessages.all(chat, messageId, RECENT_MESSAGES).reverse()
    : [];
  // The bot's own replies in the same span, so it can follow the conversation.
  const ownRows = peopleRows.length ? q.botMessagesSince.all(chat, peopleRows[0].time, messageId) : [];
  const recentRows = [...peopleRows, ...ownRows].sort((a, b) => a.time - b.time);

  // Recall: search the chat's whole history for the topic of the current message,
  // so questions about the past work without the model having to search.
  const shown = new Set([messageId, ...recentRows.map(r => r.id)]);

  if (period) {
    const block = periodBlock(chat, period, shown);
    if (block) {
      parts.push(
        '',
        `All messages from ${period.label} (${period.from}${period.to !== period.from ? ' to ' + period.to : ''}) ` +
        'that are not already in the latest messages below, oldest first:',
        block,
        `Together with the latest messages, this is the whole of ${period.label}: ` +
        'when asked what happened or was said, cover all of it, not only the latest messages. ' +
        `Only these messages and the latest messages from that date are from ${period.label}: ` +
        'your memory describes other days, so never report it as part of it.'
      );
    }
  }

  // Skipped for a period question: word matches from other days only mislead there.
  if (!optional && !period) {
    const recalled = recallBlock(chat, text, shown);
    if (recalled) {
      parts.push(
        '',
        'Earlier messages that may be relevant (found automatically by searching this chat\'s full history ' +
        'for the words of the current message; they may also be unrelated):',
        recalled,
        'If the current message asks about something said in the past, answer from these: say who said it and when, ' +
        'and quote their words. If they do not answer it, use search_chat_history with other keywords.'
      );
    }
  }

  if (RECENT_MESSAGES > 0) {
    const recent = recentRows.map(lineOf).join('\n');
    const header = peopleRows.length < RECENT_MESSAGES
      ? 'Latest messages in this chat (this is the whole stored history of the chat):'
      : `Latest messages in this chat (the last ${peopleRows.length} from people plus your replies, ` +
        `from ${fmtTime(recentRows[0].time)} ` +
        `to ${fmtTime(recentRows[recentRows.length - 1].time)}; older messages are not shown here, ` +
        'use search_chat_history for anything before that):';
    parts.push('', header, recent || '(none)');
    if (ownRows.length) {
      parts.push(
        `Lines from "${OWN_NAME}" are your own earlier replies: use them to follow the conversation ` +
        '(what you answered, what you said you would do). They may be wrong or incomplete: if one said you did not know ' +
        'or found nothing, do not repeat that, check the messages and search again. Do not repeat yourself.'
      );
    }
  }

  parts.push(
    '',
    `Current time: ${fmtTime(nowSeconds())}`
  );

  parts.push(...quoteLines({ chat, senderName, quotedId, quotedText, quotedIsBot, shown }));

  // A reply to one of the bot's messages without its name: answering is optional.
  if (optional) {
    parts.push(
      `${senderName} replied to one of YOUR messages without writing your name. ` +
      'Answer only if the message talks to you or expects something from you. ' +
      'If it is a reaction (laughter, emoji, "thanks", "ok"), or it is really meant for someone else, ' +
      `reply with exactly ${SKIP_TOKEN} and nothing else.`
    );
  }

  parts.push(
    '',
    'Before answering a question about past messages: if the sections above clearly contain the answer, use them. ' +
    'Otherwise call search_chat_history, and ALWAYS call it when the question is about the first / earliest, ' +
    'the last / latest, or messages from a specific day or period: the sections above do not show that reliably. ' +
    'Quote only messages you actually see, with their real date and sender; never make one up.',
    '',
    `Current message from ${senderName}:`, text
  );

  return parts.join('\n');
}

module.exports = { askAI, profilesBlock, buildReplyPrompt, SKIP_TOKEN };
