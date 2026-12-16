// The bot's memory about itself: facts it decided to keep (identity, life story,
// opinions, preferences). Shared across all chats so the character stays consistent.
const { q } = require('./db');
const {
  SELF_MEMORY_IN_PROMPT, SELF_MEMORY_MAX_CHARACTERS, SELF_MEMORY_MAX_PER_DAY
} = require('./config');
const { nowSeconds } = require('./util');

// Returns a short status text; the agent sees it as the tool result.
function saveSelfMemory(fact, chat) {
  const text = String(fact || '').replace(/\s+/g, ' ').trim()
    .slice(0, SELF_MEMORY_MAX_CHARACTERS);

  if (text.length < 3) return 'not saved: empty fact';
  if (q.hasBotMemory.get(text)) return 'already saved';
  if (q.countBotMemorySince.get(nowSeconds() - 86400).n >= SELF_MEMORY_MAX_PER_DAY) {
    return 'not saved: daily limit reached';
  }

  q.insertBotMemory.run(text, chat || null, nowSeconds());
  console.log('Self memory saved');
  return 'saved';
}

function selfMemoryBlock() {
  const facts = q.recentBotMemory.all(SELF_MEMORY_IN_PROMPT).reverse();
  return facts.length
    ? facts.map(f => `- ${f.fact}`).join('\n')
    : '(Nothing saved yet.)';
}

module.exports = { saveSelfMemory, selfMemoryBlock };
