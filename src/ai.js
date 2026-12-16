const { q } = require('./db');
const {
  N8N_URL, TRIGGER, RECENT_MESSAGES, AUTO_SEARCH_RESULTS, PROFILES_IN_PROMPT, OPINION_ENTRIES_PER_PERSON
} = require('./config');
const { fmtTime, nowSeconds } = require('./util');
const { selfMemoryBlock } = require('./memory');
const { aliasLines, searchMessages, formatSearchResults } = require('./search');
const { topicWords } = require('./hebrew');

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
  'Give it keywords (words that likely appear in the messages), optionally a person name and how many hours back. ' +
  'Hebrew word forms are handled for you (searching דוח also finds הדו"ח and דוחות), and a person\'s name or nickname ' +
  'in the keywords or in person (דנה, Dana) also finds the messages that person wrote. ' +
  'Use short keywords (one or two words). Try different keywords if the first search finds nothing. ' +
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
  'if you cannot tell who a name refers to, say which WhatsApp names you see instead of claiming the person was silent.';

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

function buildReplyPrompt({ isGroup, chat, senderId, senderName, text, messageId, quotedText, optional }) {
  const parts = [
    ...(isGroup ? GROUP_INSTRUCTIONS : DIRECT_INSTRUCTIONS),
    SEARCH_HINT,
    ACTION_RULES,
    SELF_MEMORY_HINT,
    '',
    'Your memory about yourself:',
    selfMemoryBlock(),
    '',
    'Saved opinion profiles:',
    profilesBlock(chat, isGroup ? null : senderId)
  ];

  const nicknames = aliasLines(chat);
  if (nicknames.length) {
    parts.push('', 'Known nicknames (nickname = WhatsApp name):', ...nicknames);
  }

  const recentRows = RECENT_MESSAGES > 0
    ? q.recentMessages.all(chat, messageId, RECENT_MESSAGES).reverse()
    : [];

  // Recall: search the chat's whole history for the topic of the current message,
  // so questions about the past work without the model having to search.
  if (!optional) {
    const recalled = recallBlock(chat, text, new Set([messageId, ...recentRows.map(r => r.id)]));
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
    const recent = recentRows
      .map(r => `[${fmtTime(r.time)}] ${r.sender}: ${r.text}`)
      .join('\n');
    parts.push('', 'Latest messages in this chat:', recent || '(none)');
  }

  parts.push(
    '',
    `Current time: ${fmtTime(nowSeconds())}`
  );

  if (quotedText) {
    parts.push(`${senderName} is replying to this earlier message:`, `"${quotedText}"`);
  }

  // A reply to one of the bot's messages without its name: answering is optional.
  if (optional) {
    parts.push(
      `${senderName} replied to one of YOUR messages without writing your name. ` +
      'Answer only if the message talks to you or expects something from you. ' +
      'If it is a reaction (laughter, emoji, "thanks", "ok"), or it is really meant for someone else, ' +
      `reply with exactly ${SKIP_TOKEN} and nothing else.`
    );
  }

  parts.push(`Current message from ${senderName}:`, text);

  return parts.join('\n');
}

module.exports = { askAI, profilesBlock, buildReplyPrompt, SKIP_TOKEN };
