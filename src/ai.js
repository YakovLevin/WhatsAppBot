const { q } = require('./db');
const {
  N8N_URL, RECENT_MESSAGES, PROFILES_IN_PROMPT, OPINION_ENTRIES_PER_PERSON
} = require('./config');
const { fmtTime, nowSeconds } = require('./util');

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
  'Use it whenever the answer depends on what was said earlier, who said what, or when. ' +
  'Give it keywords (words that likely appear in the messages), optionally a person name and how many hours back. ' +
  'Leave the keywords empty to read the latest messages. Try different keywords if the first search finds nothing. ' +
  'Never claim something was said unless the tool results or the saved profiles support it.';

const GROUP_INSTRUCTIONS = [
  'You are "סרגיי", a member of a WhatsApp group chat. Reply in the language of the question, concisely.',
  'You have notes about each participant\'s opinions and how they developed over time. Use them when asked about someone\'s position, and say plainly when you do not have enough information. Do not invent opinions.'
];

const DIRECT_INSTRUCTIONS = [
  'You are "סרגיי", chatting one-to-one on WhatsApp. Reply naturally and briefly, in the language of the person.',
  'You have notes about this person\'s opinions and what you know about them, and how those developed over time. Use them naturally and never invent facts.'
];

function buildReplyPrompt({ isGroup, chat, senderId, senderName, text, messageId }) {
  const parts = [
    ...(isGroup ? GROUP_INSTRUCTIONS : DIRECT_INSTRUCTIONS),
    SEARCH_HINT,
    '',
    'Saved opinion profiles:',
    profilesBlock(chat, isGroup ? null : senderId)
  ];

  if (RECENT_MESSAGES > 0) {
    const recent = q.recentMessages
      .all(chat, messageId, RECENT_MESSAGES)
      .reverse()
      .map(r => `[${fmtTime(r.time)}] ${r.sender}: ${r.text}`)
      .join('\n');
    parts.push('', 'Latest messages in this chat:', recent || '(none)');
  }

  parts.push(
    '',
    `Current time: ${fmtTime(nowSeconds())}`,
    `Current message from ${senderName}:`,
    text
  );

  return parts.join('\n');
}

module.exports = { askAI, profilesBlock, buildReplyPrompt };
